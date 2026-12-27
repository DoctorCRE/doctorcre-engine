import type {
	LeadContactInputs,
	LeadHandlingAdvice,
	LeadReachability,
	LeadTargetRadarSignal,
	LeadTargetReasonKind,
	LeadTargetSuggestion,
	NextLeadWorkspaceRow,
} from "../../shared/leads.ts";
import {
	type InsightSubjectKey,
	insightSubjectKey,
	type RecordInsight,
} from "../../shared/record-insight.ts";
import { shortDay } from "../plain-activity.ts";
import type { LocalContextMeta } from "../record-insights/read.ts";

export type SuggestionLead = Pick<
	NextLeadWorkspaceRow,
	| "id"
	| "party_id"
	| "name"
	| "practice_name"
	| "specialty"
	| "city"
	| "market"
	| "stage"
	| "stage_label"
	| "owner"
	| "do_not_contact"
	| "is_deal"
	| "next_action_date"
	| "est_lease_event"
	| "last_touch"
	| "updated_at"
	| "new_from_email"
> &
	Pick<LeadHandlingAdvice, "contact_eligible"> & {
		last_outbound_kind: OutboundKind | null;
		last_outbound_at: string | null;
		new_inquiry: boolean;
		inquiry: { offer_label: string } | null;
		reachability: Pick<LeadReachability, "classification"> & {
			source_inputs: Pick<LeadContactInputs, "email" | "cell" | "phone"> | null;
		};
	};

type OutboundKind = "email" | "call" | "meeting";
const outboundVerbs = {
	email: "emailed",
	call: "called",
	meeting: "met",
} satisfies Record<OutboundKind, string>;

export type RadarItem = {
	id: string;
	market_id: string | null;
	corridor: string;
	jurisdiction: string;
	category: string;
	signal_tier: number;
	relevance: number;
	title: string;
	source_url: string;
	published_at: string | null;
	detected_at: string;
};

export type LeadSuggestionInsights = {
	winners: ReadonlyMap<InsightSubjectKey, RecordInsight>;
	localContextMeta: ReadonlyMap<InsightSubjectKey, LocalContextMeta>;
};

type SuggestionEvidence = LeadSuggestionInsights | RadarItem[] | undefined;

// Compared element by element, smallest first.
type Rank = readonly (number | string)[];
type Reason = {
	kind: LeadTargetReasonKind;
	summary: string;
	rank: Rank;
};

const CLOSED_STAGES = new Set(["archived", "closed_won", "closed_lost"]);
const QUIET_STAGES = ["engaged", "qualified", "outreach_active"];
const QUIET_DAYS = 14;
const LEASE_WINDOW_DAYS = 540;
const SUMMARY_LIMIT = 120;
const DAY_MS = 86_400_000;

const central = new Intl.DateTimeFormat("en-CA", {
	timeZone: "America/Chicago",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
});
export const centralDay = (at: Date | string) => central.format(new Date(at));

function dayNumber(ymd: string) {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
	const at = Date.parse(`${ymd}T00:00:00Z`);
	return new Date(at).toISOString().startsWith(ymd) ? at / DAY_MS : null;
}

const key = (text: string | null) => text?.trim().toLowerCase() ?? "";

function compare(a: Rank, b: Rank) {
	for (const [i, value] of a.entries()) {
		const other = b[i] ?? "";
		if (value !== other) return value < other ? -1 : 1;
	}
	return 0;
}

function shorten(text: string) {
	if (text.length <= SUMMARY_LIMIT) return text;
	const cut = text.slice(0, SUMMARY_LIMIT - 1);
	return `${cut.slice(0, cut.lastIndexOf(" ") + 1 || cut.length).trimEnd()}…`;
}

const hasRoute = ({ reachability }: SuggestionLead) =>
	reachability.classification === "reachable" ||
	[
		reachability.source_inputs?.email,
		reachability.source_inputs?.cell,
		reachability.source_inputs?.phone,
	].some((route) => key(route ?? null) !== "");

function localContextReason(
	insight: RecordInsight | undefined,
	meta: LocalContextMeta | undefined,
): Reason | null {
	if (insight?.kind !== "local_context") return null;
	const title = insight.evidence.radar_item_title;
	const summary =
		meta?.category && title
			? `Territory Radar (${meta.category.replaceAll("_", " ")}): ${title}`
			: insight.headline;
	return {
		kind: "territory_radar_signal",
		summary: shorten(summary),
		rank: [-Date.parse(insight.event_date)],
	};
}

// One rule per reason, strongest first; a lead shows the first that applies.
function strongestReason(
	lead: SuggestionLead,
	todayYmd: string,
	today: number,
	insight: RecordInsight | undefined,
	meta: LocalContextMeta | undefined,
	useLegacyInquiry: boolean,
): Reason | null {
	const newest = [-Date.parse(lead.updated_at)];
	const unseen = insight?.kind === "inquiry" && insight.unseen;
	if (unseen || (useLegacyInquiry && lead.new_inquiry)) {
		const offer = unseen
			? insight.evidence.offer.label
			: lead.inquiry?.offer_label;
		return {
			kind: "new_inquiry",
			summary: offer ? `Unseen inquiry: ${offer}` : "Unseen marketing inquiry",
			rank: newest,
		};
	}
	if (lead.new_from_email)
		return {
			kind: "new_from_email",
			summary:
				lead.last_outbound_kind && lead.last_outbound_at
					? `From email · ${outboundVerbs[lead.last_outbound_kind]} ${shortDay(centralDay(lead.last_outbound_at), todayYmd)}`
					: "New lead from email awaiting review",
			rank: newest,
		};
	const due = lead.next_action_date;
	const dueDay = due === null ? null : dayNumber(due);
	if (due !== null && dueDay !== null && dueDay <= today)
		return {
			kind: "overdue_next_step",
			summary: `Next step due ${shortDay(due, todayYmd)}`,
			rank: [dueDay],
		};
	const lease = lead.est_lease_event;
	const leaseDay = lease === null ? null : dayNumber(lease);
	if (
		lease !== null &&
		leaseDay !== null &&
		leaseDay >= today &&
		leaseDay <= today + LEASE_WINDOW_DAYS
	)
		return {
			kind: "upcoming_lease_window",
			summary: `Estimated lease window ${shortDay(lease, todayYmd)}`,
			rank: [leaseDay],
		};
	return localContextReason(insight, meta) ?? quietReason(lead, today);
}

function quietReason(lead: SuggestionLead, today: number): Reason | null {
	const stage = QUIET_STAGES.indexOf(lead.stage);
	if (stage === -1 || !hasRoute(lead)) return null;
	if (lead.last_touch === null)
		return {
			kind: "quiet_active_lead",
			summary: "Active stage with no recorded touch",
			rank: [stage, Number.NEGATIVE_INFINITY],
		};
	const touched = dayNumber(centralDay(lead.last_touch)) ?? today;
	const quietDays = today - touched;
	return quietDays < QUIET_DAYS
		? null
		: {
				kind: "quiet_active_lead",
				summary: `No recorded touch in ${quietDays} days`,
				rank: [stage, touched],
			};
}

const KIND_ORDER: LeadTargetReasonKind[] = [
	"new_inquiry",
	"new_from_email",
	"overdue_next_step",
	"upcoming_lease_window",
	"territory_radar_signal",
	"quiet_active_lead",
];

function radarSignal(
	reason: Reason,
	insight: RecordInsight | undefined,
	meta?: LocalContextMeta,
): LeadTargetRadarSignal | null {
	if (
		reason.kind !== "territory_radar_signal" ||
		insight?.kind !== "local_context"
	)
		return null;
	return {
		item_id: insight.source_id,
		title: insight.evidence.radar_item_title ?? insight.headline,
		category: meta?.category ?? insight.kind,
		corridor: meta?.corridor ?? "",
		source_url: insight.evidence.source_url,
		published_at:
			insight.date_basis === "published" ? insight.event_date : null,
	};
}

function rankLeadSuggestions(
	leads: SuggestionLead[],
	evidence: SuggestionEvidence,
	todayYmd: string,
) {
	const today = dayNumber(todayYmd);
	if (today === null) throw new Error(`invalid day ${todayYmd}`);
	const insights = Array.isArray(evidence) ? undefined : evidence;
	return leads
		.filter(
			(lead) =>
				lead.contact_eligible &&
				!lead.do_not_contact &&
				!lead.is_deal &&
				!CLOSED_STAGES.has(lead.stage),
		)
		.flatMap((lead) => {
			const subject = insightSubjectKey({ kind: "lead", id: lead.party_id });
			const insight = insights?.winners.get(subject);
			const meta = insights?.localContextMeta.get(subject);
			const reason = strongestReason(
				lead,
				todayYmd,
				today,
				insight,
				meta,
				!insights,
			);
			if (!reason) return [];
			const rank = [
				KIND_ORDER.indexOf(reason.kind),
				...reason.rank,
				lead.name,
				lead.id,
			];
			const radar = radarSignal(reason, insight, meta);
			return [{ lead, reason, rank, insight, radar }];
		})
		.sort((a, b) => compare(a.rank, b.rank));
}

function suggestion({
	lead,
	reason,
	insight,
	radar,
}: {
	lead: SuggestionLead;
	reason: Reason;
	insight: RecordInsight | undefined;
	radar: LeadTargetRadarSignal | null;
}): LeadTargetSuggestion {
	return {
		lead_id: lead.id,
		party_id: lead.party_id,
		name: lead.name,
		practice_name: lead.practice_name,
		specialty: lead.specialty,
		city: lead.city,
		market: lead.market?.name ?? null,
		stage: lead.stage,
		stage_label: lead.stage_label,
		owner: lead.owner,
		reason_kind: reason.kind,
		reason_summary: reason.summary,
		radar_signal: radar,
		...(insight && { insight }),
	};
}

export function buildLeadSuggestions(
	leads: SuggestionLead[],
	evidence: SuggestionEvidence,
	todayYmd: string,
	limit = 8,
) {
	return rankLeadSuggestions(leads, evidence, todayYmd)
		.slice(0, limit)
		.map(suggestion);
}

export function buildOwnerLeadSuggestions(
	leads: SuggestionLead[],
	evidence: SuggestionEvidence,
	todayYmd: string,
) {
	const perOwner = new Map<string | null, number>();
	const kept = new Map<string, LeadTargetSuggestion>();
	// A daily call target needs a phone or email to act on.
	for (const ranked of rankLeadSuggestions(
		leads.filter(hasRoute),
		evidence,
		todayYmd,
	)) {
		const { id, owner } = ranked.lead;
		const count = perOwner.get(owner) ?? 0;
		if (count >= 10 || kept.has(id)) continue;
		perOwner.set(owner, count + 1);
		kept.set(id, suggestion(ranked));
	}
	return [...kept.values()];
}
