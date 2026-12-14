import type { NextLeadWorkspaceRow, QuietFollowUp } from "./leads.ts";

type LeaseConfidence = "high" | "medium" | "low";

type ReasonEvidence =
	| { kind: "segment"; value: string }
	| {
			kind: "lease_estimate";
			date: string;
			confidence: LeaseConfidence | null;
	  };

const segmentReasons = [
	["relocating", "relocation", /\b(relocat\w*|out of state|inbound move\w*)\b/],
	[
		"lease_renewal",
		"renewal",
		/\b(lease renew\w*|lease expir\w*|lease event\w*|t[123])\b/,
	],
	["associate", "associate", /\bassociate\w*\b/],
	[
		"transition",
		"transition",
		/\b(transition\w*|exit\w*|post sale|retir\w*|winding down|practice sale)\b/,
	],
	[
		"startup",
		"startup",
		/\b(start ?ups?|new entit\w*|new formation\w*|pre entity|new practice)\b/,
	],
	[
		"expansion",
		"expansion",
		/\b(expansion|practice owners?|owner occup\w*|institutional|national accounts?|second location|2nd location|additional location)\b/,
	],
] as const;

type ProspectReason =
	| { kind: "unknown"; confidence: "unknown" }
	| {
			kind: (typeof segmentReasons)[number][0];
			confidence: "possible";
			label: string;
			evidence: ReasonEvidence;
	  };

export function prospectReason({
	segment,
	est_lease_event,
	event_confidence,
}: {
	segment?: string | null;
	est_lease_event?: string | null;
	event_confidence?: string | null;
}): ProspectReason {
	const words = segment?.toLowerCase().replace(/[^a-z0-9]+/g, " ");
	const match = segmentReasons.find(
		([, , pattern]) => words && pattern.test(words),
	);
	if ((!match || match[0] === "lease_renewal") && est_lease_event) {
		const confidence =
			event_confidence === "high" ||
			event_confidence === "medium" ||
			event_confidence === "low"
				? event_confidence
				: null;
		return {
			kind: "lease_renewal",
			confidence: "possible",
			label: "Possible renewal",
			evidence: { kind: "lease_estimate", date: est_lease_event, confidence },
		};
	}
	if (match && segment) {
		return {
			kind: match[0],
			confidence: "possible",
			label: `Possible ${match[1]}`,
			evidence: { kind: "segment", value: segment },
		};
	}
	return { kind: "unknown", confidence: "unknown" };
}

type LeadAttentionInput = Partial<
	Pick<
		NextLeadWorkspaceRow,
		"new_from_email" | "segment" | "est_lease_event" | "event_confidence"
	>
> & { new_inquiry?: boolean };
type AttentionBadge = { label: string; tone: "danger" | "info" };
const priorities = {
	inquiry: 0,
	mail: 1,
	commitment: 2,
	quiet: 3,
	possible: 4,
	unknown: 5,
} as const;
type LeadPriority = keyof typeof priorities;
type LeadAttention = {
	priority: (typeof priorities)[LeadPriority];
	urgent: boolean;
	commitment: string;
	badge: AttentionBadge | null;
	needsAttention: boolean;
	reason: ProspectReason;
};

const badges = {
	lateFollowUp: { label: "Follow-up late", tone: "danger" },
	inquiry: { label: "New inquiry", tone: "info" },
	mail: { label: "New from email", tone: "info" },
	lateStep: { label: "Next step late", tone: "danger" },
	todayStep: { label: "Next step due today", tone: "info" },
	todayFollowUp: { label: "Follow-up due today", tone: "info" },
} satisfies Record<string, AttentionBadge>;

export function leadAttention(
	lead: LeadAttentionInput,
	{
		quiet,
		emailAcknowledged,
		nextActionDay,
		today,
	}: {
		quiet: Pick<QuietFollowUp, "days_overdue"> | undefined;
		emailAcknowledged: boolean;
		nextActionDay: string | null;
		today: string;
	},
): LeadAttention {
	const reason = prospectReason(lead);
	const lateFollowUp =
		quiet && quiet.days_overdue > 0 ? badges.lateFollowUp : null;
	function ranked(
		rank: LeadPriority,
		badge: AttentionBadge | null,
		commitment = "",
	): LeadAttention {
		const priority = priorities[rank];
		return {
			priority,
			urgent: priority < priorities.quiet,
			commitment,
			badge: lateFollowUp ?? badge,
			needsAttention: priority <= priorities.quiet,
			reason,
		};
	}
	if (lead.new_inquiry === true) return ranked("inquiry", badges.inquiry);
	if (lead.new_from_email && !emailAcknowledged)
		return ranked("mail", badges.mail);
	if (nextActionDay && nextActionDay <= today) {
		const step = nextActionDay < today ? badges.lateStep : badges.todayStep;
		return ranked("commitment", step, nextActionDay);
	}
	if (quiet) return ranked("quiet", badges.todayFollowUp);
	if (reason.confidence === "possible")
		return ranked("possible", { label: reason.label, tone: "info" });
	return ranked("unknown", null);
}
