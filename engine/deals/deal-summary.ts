import type {
	DealCorrespondence,
	DealSummaryBrief,
} from "../../shared/deals.ts";
import { criticalDateLabel } from "./checklist.ts";

type Text = string | null;

export type DealSummaryFacts = {
	today: string;
	phase_label: Text;
	cohort: Text;
	outcome: "won" | "lost" | null;
	parked: boolean | null;
	attention: { reason: string } | null;
	offers: { status: Text; from_party_name: Text }[];
	next_actions: {
		status: Text;
		owner: Text;
		due_on: Text;
		display_title: Text;
	}[];
	next_critical_date: { kind: Text; due_on: Text } | null;
	correspondence: DealCorrespondence[];
	email_follow_ups: { title: string }[];
	holders: { display_name: string }[];
	has_notes: boolean;
	signal_times: Text[];
};

const HEADLINE_MAX = 140;
const ISSUE_MAX = 3;
const URGENT_DAYS = 14;
const DAY_MS = 86_400_000;

const clip = (text: string, max: number) =>
	text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

const plural = (total: number, noun: string) =>
	`${total} ${noun}${total === 1 ? "" : "s"}`;

// Partner slugs read as their first names on screen ("joe" -> "Joe").
const partnerName = (slug: string) =>
	slug.charAt(0).toUpperCase() + slug.slice(1);

const daysUntil = (today: string, day: string) =>
	Math.round((Date.parse(day) - Date.parse(today)) / DAY_MS);

function standing({ cohort, outcome, parked, phase_label }: DealSummaryFacts) {
	const phase = phase_label?.trim() || null;
	if (outcome === "lost" || cohort === "lost")
		return { label: "Lost", clause: "The deal was lost" };
	if (cohort === "closed_won")
		return { label: "Closed", clause: "The deal closed" };
	if (parked)
		return {
			label: phase ? `Parked in ${phase}` : "Parked",
			clause: phase
				? `The deal is parked in the ${phase} phase`
				: "The deal is parked",
		};
	return phase
		? { label: phase, clause: `The deal is in the ${phase} phase` }
		: null;
}

function openSteps({ next_actions, today }: DealSummaryFacts) {
	return next_actions
		.filter((step) => step.status === "open" && step.display_title)
		.map((step) => ({
			...step,
			title: step.display_title ?? "",
			overdue: step.due_on !== null && step.due_on < today,
		}))
		.sort((a, b) =>
			a.due_on === null || b.due_on === null
				? Number(a.due_on === null) - Number(b.due_on === null)
				: a.due_on.localeCompare(b.due_on),
		);
}

function latestEmail({ correspondence }: DealSummaryFacts) {
	for (const entry of correspondence) if (entry.kind === "email") return entry;
	return null;
}

function headlineSignal(facts: DealSummaryFacts) {
	const accepted = facts.offers.find(({ status }) => status === "accepted");
	if (accepted)
		return accepted.from_party_name
			? `Offer from ${accepted.from_party_name} accepted`
			: "Offer accepted";
	const open = facts.offers.filter(({ status }) => status === "open");
	if (open.length === 1 && open[0]?.from_party_name)
		return `Open offer from ${open[0].from_party_name}`;
	if (open.length) return plural(open.length, "open offer");
	const [step] = openSteps(facts);
	if (step?.overdue) return `Overdue: ${step.title}`;
	const date = facts.next_critical_date;
	if (date?.due_on) return `${criticalDateLabel(date.kind)} due ${date.due_on}`;
	if (step) return `Next: ${step.title}`;
	const email = latestEmail(facts);
	if (email) return `Latest email: ${email.subject}`;
	return null;
}

function offerClause({ offers }: DealSummaryFacts) {
	if (offers.some(({ status }) => status === "accepted"))
		return "an accepted offer";
	const open = offers.filter(({ status }) => status === "open").length;
	return open ? plural(open, "open offer") : null;
}

function standingSentence(facts: DealSummaryFacts, clause: string | null) {
	const steps = openSteps(facts).length;
	const parts = [
		offerClause(facts),
		steps ? plural(steps, "open next step") : null,
	].filter((part) => part !== null);
	const listed = parts.join(" and ");
	if (clause) return sentence(listed ? `${clause} with ${listed}` : clause);
	return listed ? sentence(`The record shows ${listed}`) : null;
}

function currentSentence(facts: DealSummaryFacts) {
	const email = latestEmail(facts);
	const summary = email?.summary?.trim();
	if (email && summary) {
		const from = email.sender_name ?? email.sender;
		return sentence(
			`Latest from ${from} on ${email.happened_at.slice(0, 10)}: ${clip(summary, 200)}`,
		);
	}
	const [step] = openSteps(facts);
	if (step)
		return sentence(
			step.due_on
				? `Next step is ${step.title}, due ${step.due_on}`
				: `Next step is ${step.title}`,
		);
	const date = facts.next_critical_date;
	if (date?.due_on)
		return `The next deadline is ${criticalDateLabel(date.kind)} on ${date.due_on}.`;
	if (email)
		return `The latest email, ${email.subject}, came on ${email.happened_at.slice(0, 10)}.`;
	const meeting = facts.correspondence[0];
	if (meeting)
		return `The latest meeting was on ${meeting.happened_at.slice(0, 10)}.`;
	return null;
}

function waitingOn(facts: DealSummaryFacts): DealSummaryBrief["waiting_on"] {
	const [holder] = facts.holders;
	if (holder)
		return {
			role: "partner",
			name: holder.display_name,
			reason: "A proposal is waiting for review",
		};
	const step = openSteps(facts).find(({ owner }) => owner);
	return step?.owner
		? { role: "partner", name: partnerName(step.owner), reason: step.title }
		: null;
}

function openIssues(facts: DealSummaryFacts) {
	const date = facts.next_critical_date;
	const urgent =
		date?.due_on && daysUntil(facts.today, date.due_on) <= URGENT_DAYS
			? `${criticalDateLabel(date.kind)} due ${date.due_on}`
			: null;
	const issues = [
		facts.attention?.reason ?? null,
		...openSteps(facts)
			.filter(({ overdue }) => overdue)
			.map(({ title, due_on }) => `${title} was due ${due_on}`),
		urgent,
		...facts.email_follow_ups.map(({ title }) => title),
	].filter((issue): issue is string => Boolean(issue?.trim()));
	return [...new Set(issues)].slice(0, ISSUE_MAX);
}

function newest(times: Text[]) {
	const stamps = times
		.map((time) => (time ? Date.parse(time) : Number.NaN))
		.filter((stamp) => !Number.isNaN(stamp));
	return stamps.length ? new Date(Math.max(...stamps)).toISOString() : "";
}

// Only open work on an active deal is current; an ended or parked deal keeps
// its history without claiming overdue steps or live offers.
const isActive = ({ cohort, parked }: DealSummaryFacts) =>
	cohort === "open" && !parked;

function settled(facts: DealSummaryFacts): DealSummaryFacts {
	return {
		...facts,
		offers: facts.offers.filter(({ status }) => status !== "open"),
		next_actions: [],
	};
}

function hasSignals(facts: DealSummaryFacts) {
	return (
		facts.offers.length > 0 ||
		openSteps(facts).length > 0 ||
		facts.next_critical_date?.due_on != null ||
		facts.correspondence.length > 0 ||
		facts.email_follow_ups.length > 0 ||
		facts.holders.length > 0 ||
		facts.attention !== null ||
		facts.has_notes
	);
}

export function buildDealSummaryBrief(
	given: DealSummaryFacts,
): DealSummaryBrief | null {
	const active = isActive(given);
	const facts = active ? given : settled(given);
	const state = standing(facts);
	const synthesized = hasSignals(facts);
	if (!state && !synthesized) return null;
	const signal = headlineSignal(facts);
	const headline = [state?.label, signal].filter(Boolean).join(" · ");
	const narrative = [
		standingSentence(facts, state?.clause ?? null),
		currentSentence(facts),
	]
		.filter(Boolean)
		.join(" ");
	return {
		headline: clip(headline || "Deal activity recorded", HEADLINE_MAX),
		narrative: narrative || "Activity is recorded on this deal.",
		waiting_on: active ? waitingOn(facts) : null,
		open_issues: active ? openIssues(facts) : [],
		updated_at: newest(facts.signal_times) || newest([facts.today]),
		source: synthesized ? "synthesized" : "fallback",
	};
}
