import type {
	LeadContactInputs,
	LeadHandlingAdvice,
	LeadReachability,
	LeadTargetRadarSignal,
	LeadTargetReasonKind,
	LeadTargetSuggestion,
	NextLeadWorkspaceRow,
} from "../../shared/leads.ts";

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

// Compared element by element, smallest first.
type Rank = readonly (number | string)[];
type Reason = {
	kind: LeadTargetReasonKind;
	summary: string;
	rank: Rank;
	radar: RadarItem | null;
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

const itemRank = (item: RadarItem): Rank => [
	item.category === "medical" ? 0 : 1,
	-item.relevance,
	item.signal_tier,
];

function radarFor(lead: SuggestionLead, items: RadarItem[]) {
	const city = key(lead.city);
	const marketId = lead.market?.id;
	const ranked = items.flatMap((item) => {
		const inMarket = marketId !== undefined && item.market_id === marketId;
		const inCity =
			city !== "" &&
			(key(item.corridor) === city || key(item.jurisdiction) === city);
		if (!inMarket && !inCity) return [];
		const rank: Rank = [
			inMarket ? 0 : 1,
			...itemRank(item),
			-Date.parse(item.published_at ?? item.detected_at),
			item.id,
		];
		return [{ item, rank }];
	});
	return ranked.sort((a, b) => compare(a.rank, b.rank))[0]?.item ?? null;
}

const hasRoute = ({ reachability }: SuggestionLead) =>
	reachability.classification === "reachable" ||
	[
		reachability.source_inputs?.email,
		reachability.source_inputs?.cell,
		reachability.source_inputs?.phone,
	].some((route) => key(route ?? null) !== "");

// One rule per reason, strongest first; a lead shows the first that applies.
function strongestReason(
	lead: SuggestionLead,
	items: RadarItem[],
	today: number,
): Reason | null {
	const newest = [-Date.parse(lead.updated_at)];
	if (lead.new_inquiry)
		return {
			kind: "new_inquiry",
			summary: lead.inquiry
				? `Unseen inquiry: ${lead.inquiry.offer_label}`
				: "Unseen marketing inquiry",
			rank: newest,
			radar: null,
		};
	if (lead.new_from_email)
		return {
			kind: "new_from_email",
			summary:
				lead.last_outbound_kind && lead.last_outbound_at
					? `Lead from email · ${outboundVerbs[lead.last_outbound_kind]} ${centralDay(lead.last_outbound_at)}`
					: "New lead from email awaiting review",
			rank: newest,
			radar: null,
		};
	const due = lead.next_action_date;
	const dueDay = due === null ? null : dayNumber(due);
	if (due !== null && dueDay !== null && dueDay <= today)
		return {
			kind: "overdue_next_step",
			summary: `Next step due ${due}`,
			rank: [dueDay],
			radar: null,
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
			summary: `Estimated lease window ${lease}`,
			rank: [leaseDay],
			radar: null,
		};
	const radar = radarFor(lead, items);
	if (radar)
		return {
			kind: "territory_radar_signal",
			summary: shorten(
				`Territory Radar (${radar.category.replaceAll("_", " ")}): ${radar.title}`,
			),
			rank: itemRank(radar),
			radar,
		};
	const stage = QUIET_STAGES.indexOf(lead.stage);
	if (stage === -1 || !hasRoute(lead)) return null;
	if (lead.last_touch === null)
		return {
			kind: "quiet_active_lead",
			summary: "Active stage with no recorded touch",
			rank: [stage, Number.NEGATIVE_INFINITY],
			radar: null,
		};
	const touched = dayNumber(centralDay(lead.last_touch)) ?? today;
	const quietDays = today - touched;
	return quietDays < QUIET_DAYS
		? null
		: {
				kind: "quiet_active_lead",
				summary: `No recorded touch in ${quietDays} days`,
				rank: [stage, touched],
				radar: null,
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

const radarSignal = (item: RadarItem): LeadTargetRadarSignal => ({
	item_id: item.id,
	title: item.title,
	category: item.category,
	corridor: item.corridor,
	source_url: item.source_url,
	published_at: item.published_at,
});

function rankLeadSuggestions(
	leads: SuggestionLead[],
	radarItems: RadarItem[],
	todayYmd: string,
) {
	const today = dayNumber(todayYmd);
	if (today === null) throw new Error(`invalid day ${todayYmd}`);
	return leads
		.filter(
			(lead) =>
				lead.contact_eligible &&
				!lead.do_not_contact &&
				!lead.is_deal &&
				!CLOSED_STAGES.has(lead.stage),
		)
		.flatMap((lead) => {
			const reason = strongestReason(lead, radarItems, today);
			if (!reason) return [];
			const rank = [
				KIND_ORDER.indexOf(reason.kind),
				...reason.rank,
				lead.name,
				lead.id,
			];
			return [{ lead, reason, rank }];
		})
		.sort((a, b) => compare(a.rank, b.rank));
}

function suggestion({
	lead,
	reason,
}: {
	lead: SuggestionLead;
	reason: Reason;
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
		radar_signal: reason.radar && radarSignal(reason.radar),
	};
}

export function buildLeadSuggestions(
	leads: SuggestionLead[],
	radarItems: RadarItem[],
	todayYmd: string,
	limit = 8,
) {
	return rankLeadSuggestions(leads, radarItems, todayYmd)
		.slice(0, limit)
		.map(suggestion);
}

export function buildOwnerLeadSuggestions(
	leads: SuggestionLead[],
	radarItems: RadarItem[],
	todayYmd: string,
) {
	const perOwner = new Map<string | null, number>();
	const kept = new Map<string, LeadTargetSuggestion>();
	// A daily call target needs a phone or email to act on.
	for (const ranked of rankLeadSuggestions(
		leads.filter(hasRoute),
		radarItems,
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
