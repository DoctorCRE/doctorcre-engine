import type {
	DealCorrespondence,
	DealNote,
	DealNoteDigest,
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
	offers: {
		status: Text;
		from_party_name: Text;
		offered_at: Text;
		round: number | null;
	}[];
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
	thread: DealNote[];
	activities: { kind: Text; summary: Text; occurred_at: Text }[];
	properties: { name: Text; address: string; toured_at: Text }[];
	signal_times: Text[];
};

const HEADLINE_MAX = 140;
const ISSUE_MAX = 3;
const URGENT_DAYS = 14;
const DAY_MS = 86_400_000;
const ARC_DAYS = 30;
const ARC_BEATS = 3;
const CLAUSE_MAX = 120;
const DIGEST_MAX = 200;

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
	if (!email) return null;
	const subject = email.subject.trim();
	return subject
		? `Latest email: ${subject}`
		: `Latest email from ${senderOf(email)}`;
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

type EmailEntry = Extract<DealCorrespondence, { kind: "email" }>;

const senderOf = (email: EmailEntry) => email.sender_name ?? email.sender;

const firstLine = (text: Text) => text?.trim().split("\n")[0]?.trim() ?? "";

const LOWER_STARTS =
	/^(The|A|An|We|They|She|He|It|This|That|There|Our|Their|Client|Landlord|Tenant)\b/;

// Quoted source text joins mid-sentence: drop its end mark and lower a
// common opening word, leaving names and acronyms as written.
function clause(text: Text) {
	const line = clip(firstLine(text).replace(/[.!?]+$/, ""), CLAUSE_MAX);
	return LOWER_STARTS.test(line)
		? line.charAt(0).toLowerCase() + line.slice(1)
		: line;
}

const stamp = (time: Text) => (time ? Date.parse(time) : Number.NaN);

type Beat = { at: number; day: string; subject: string; predicate: string };

function beat(time: Text, subject: string, predicate: string): Beat | null {
	const at = stamp(time);
	return time && !Number.isNaN(at)
		? { at, day: time.slice(0, 10), subject, predicate }
		: null;
}

function latestBy<T>(rows: T[], time: (row: T) => Text) {
	let best: T | null = null;
	let bestAt = Number.NEGATIVE_INFINITY;
	for (const row of rows) {
		const at = stamp(time(row));
		if (at > bestAt) [best, bestAt] = [row, at];
	}
	return best;
}

function listed(names: string[]) {
	return names.length <= 2
		? names.join(" and ")
		: `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
}

function tourBeat({ properties }: DealSummaryFacts) {
	const latest = latestBy(properties, ({ toured_at }) => toured_at);
	if (!latest?.toured_at) return null;
	const day = latest.toured_at.slice(0, 10);
	const visited = properties
		.filter(({ toured_at }) => toured_at?.slice(0, 10) === day)
		.map(({ name, address }) => name ?? address);
	return beat(latest.toured_at, "the team", `toured ${listed(visited)}`);
}

function emailBeat(facts: DealSummaryFacts) {
	const email = latestEmail(facts);
	if (!email) return null;
	const summary = clause(email.summary);
	const subject = email.subject.trim();
	const predicate = summary
		? `wrote that ${summary}`
		: subject
			? `emailed about ${clip(subject, CLAUSE_MAX)}`
			: "emailed";
	return beat(email.happened_at, senderOf(email), predicate);
}

function meetingBeat({ correspondence }: DealSummaryFacts) {
	const meeting = correspondence.find(
		(entry) => entry.kind === "meeting" && !entry.properties?.length,
	);
	if (meeting?.kind !== "meeting") return null;
	const title = clause(meeting.title);
	return beat(
		meeting.happened_at,
		"the team",
		title ? `met about ${title}` : "met",
	);
}

function callBeat({ activities }: DealSummaryFacts) {
	const call = latestBy(
		activities.filter(({ kind }) => kind === "call"),
		({ occurred_at }) => occurred_at,
	);
	if (!call) return null;
	const about = clause(call.summary);
	return beat(
		call.occurred_at,
		"the team",
		about ? `logged a call about ${about}` : "logged a call",
	);
}

function noteBeat({ thread }: DealSummaryFacts) {
	const note = latestBy(
		thread.filter(({ origin, text }) => origin === "partner" && clause(text)),
		({ created_at }) => created_at,
	);
	if (!note) return null;
	return beat(
		note.created_at,
		note.actor ? partnerName(note.actor) : "A partner",
		`noted that ${clause(note.text)}`,
	);
}

function offerBeat({ offers }: DealSummaryFacts) {
	const offer = latestBy(offers, ({ offered_at }) => offered_at);
	if (!offer) return null;
	const from = offer.from_party_name ?? "The other side";
	if (offer.status === "accepted")
		return beat(offer.offered_at, `${from}'s offer`, "was accepted");
	return beat(
		offer.offered_at,
		from,
		offer.round && offer.round > 1
			? `sent a round ${offer.round} offer`
			: "made an offer",
	);
}

// The newest beat of each kind within a month of the latest one, told in
// order so the sentence reads as one arc rather than a list of events.
function arcSentence(facts: DealSummaryFacts) {
	const beats = [
		tourBeat(facts),
		emailBeat(facts),
		meetingBeat(facts),
		callBeat(facts),
		noteBeat(facts),
		offerBeat(facts),
	].filter((entry) => entry !== null);
	const newest = Math.max(...beats.map(({ at }) => at));
	const arc = beats
		.filter(({ at }) => newest - at <= ARC_DAYS * DAY_MS)
		.sort((a, b) => b.at - a.at)
		.slice(0, ARC_BEATS)
		.reverse();
	const [first] = arc;
	if (!first) return null;
	const clauses = arc.map(({ subject, predicate }, index) =>
		subject === arc[index - 1]?.subject ? predicate : `${subject} ${predicate}`,
	);
	const opening = arc.length === 1 ? `On ${first.day}` : `Since ${first.day}`;
	return sentence(`${opening}, ${listed(clauses)}`);
}

function forwardSentence(facts: DealSummaryFacts) {
	const [step] = openSteps(facts);
	const date = facts.next_critical_date;
	const deadline = date?.due_on
		? `${criticalDateLabel(date.kind)} on ${date.due_on}`
		: null;
	if (!step) return deadline ? `The next deadline is ${deadline}.` : null;
	return sentence(
		[
			`Next step is ${step.title}`,
			step.due_on && `due ${step.due_on}`,
			deadline && `and the next deadline is ${deadline}`,
		]
			.filter(Boolean)
			.join(", "),
	);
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
		facts.thread.length > 0
	);
}

export function buildDealSummaryBrief(
	given: DealSummaryFacts,
): DealSummaryBrief | null {
	const active = isActive(given);
	const facts = active ? given : settled(given);
	const state = standing(facts);
	const arc = arcSentence(facts);
	const synthesized = arc !== null || hasSignals(facts);
	if (!state && !synthesized) return null;
	const signal = headlineSignal(facts);
	const headline = [state?.label, signal].filter(Boolean).join(" · ");
	const narrative = [
		standingSentence(facts, state?.clause ?? null),
		arc,
		forwardSentence(facts),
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

const repeatKey = (line: string) => line.toLowerCase();

function digestText(lines: string[], repeated: boolean) {
	const [line = ""] = lines;
	if (lines.length === 1) return clip(line, DIGEST_MAX);
	return clip(
		repeated
			? `${line} (${lines.length} notes)`
			: `${lines.length} imported notes: ${lines.join("; ")}`,
		DIGEST_MAX,
	);
}

/**
 * A condensed view of a newest-first note thread: imported notes that repeat
 * the same first line become one entry, and consecutive same-day imported
 * notes become one entry. Partner and system notes always stay their own.
 */
export function noteDigests(thread: DealNote[]): DealNoteDigest[] {
	const notes = thread.flatMap(
		({ id, text, created_at, origin = "system" }) => {
			const line = firstLine(text);
			return id && line ? [{ id, line, created_at, origin }] : [];
		},
	);
	const imported = notes.filter(({ origin }) => origin === "ai_import");
	const repeats = Map.groupBy(imported, ({ line }) => repeatKey(line));
	const groups: { key: string; repeated: boolean; notes: typeof notes }[] = [];
	for (const note of notes) {
		const repeated = (repeats.get(repeatKey(note.line))?.length ?? 0) > 1;
		const key =
			note.origin !== "ai_import"
				? `note:${note.id}`
				: repeated
					? `same:${repeatKey(note.line)}`
					: `day:${note.created_at?.slice(0, 10)}`;
		const last = groups.at(-1);
		const group = repeated
			? groups.find((entry) => entry.key === key)
			: last?.key === key
				? last
				: undefined;
		if (group) group.notes.push(note);
		else groups.push({ key, repeated, notes: [note] });
	}
	return groups.map(({ repeated, notes: members }) => ({
		text: digestText(
			members.map(({ line }) => line),
			repeated,
		),
		origin: members[0]?.origin ?? "system",
		count: members.length,
		latest_at: members[0]?.created_at ?? null,
		source_note_ids: members.map(({ id }) => id),
	}));
}
