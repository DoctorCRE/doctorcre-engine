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
	client_name: Text;
	client_email: Text;
	participants: { name: Text; email: Text; role: Text; actor?: Text }[];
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
const NOTE_MAX = 100;
const DIGEST_MAX = 200;
const QUIET = "No recent activity";

const clip = (text: string, max: number) => {
	if (text.length <= max) return text;
	const head = text.slice(0, max - 1);
	const words = /^\s/.test(text.slice(head.length))
		? head
		: head.replace(/\s+\S*$/, "");
	return `${(words || head).replace(/[\s,;:.·–—-]+$/, "")}…`;
};

const plural = (total: number, noun: string) =>
	`${total} ${noun}${total === 1 ? "" : "s"}`;

const capitalize = (text: string) =>
	text.charAt(0).toUpperCase() + text.slice(1);

const daysUntil = (today: string, day: string) =>
	Math.round((Date.parse(day) - Date.parse(today)) / DAY_MS);

const MONTHS = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
];

/** "2026-03-09" reads "Mar 9"; a day outside today's year keeps its year. */
function shortDay(day: string, today: string) {
	const [year, month, date] = day.slice(0, 10).split("-");
	const label = `${MONTHS[Number(month) - 1]} ${Number(date)}`;
	return year === today.slice(0, 4) ? label : `${label}, ${year}`;
}

const dueLabel = (kind: Text, day: string, today: string) =>
	`${criticalDateLabel(kind)} ${day < today ? "was due" : "due"} ${shortDay(day, today)}`;

// A month spelled out or cut short, never a word like "Maybe"; a day
// followed by a rate ("Apr 6%") or a ratio followed by a unit ("3/4 mile")
// is not a date.
const MENTIONED_DAY =
	/\b(?:(\d{4})-(\d{2})-(\d{2})|(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?|(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?(?!\s*(?:mi(?:les?)?|acres?|in(?:ch(?:es)?)?|f(?:ee|oo)?t|sf|sq|square|yards?|blocks?|of)\b))\b(?![.,]?\d|\s*%)/gi;
const YEAR_ROLL_DAYS = 60;

const isoDay = (year: number, month: number, date: number) =>
	`${year}-${String(month).padStart(2, "0")}-${String(date).padStart(2, "0")}`;

const realDay = (year: number, month: number, date: number) =>
	month >= 1 &&
	month <= 12 &&
	date >= 1 &&
	date <= new Date(Date.UTC(year, month, 0)).getUTCDate();

// A day named without a year belongs to the year the text was written,
// or the next one when it would fall well before that writing.
function mentionedDays(text: string, written: string) {
	return [...text.matchAll(MENTIONED_DAY)].flatMap((found) => {
		const [, isoYear, isoMonth, isoDate, name, nameDate, nameYear] = found;
		const month = isoYear
			? Number(isoMonth)
			: name
				? MONTHS.findIndex(
						(entry) => entry.toLowerCase() === name.slice(0, 3).toLowerCase(),
					) + 1
				: Number(found[7]);
		const date = Number(isoYear ? isoDate : name ? nameDate : found[8]);
		const stated = isoYear ?? nameYear ?? found[9];
		const writtenYear = Number(written.slice(0, 4));
		const year = stated
			? Number(stated)
			: daysUntil(written.slice(0, 10), isoDay(writtenYear, month, date)) <
					-YEAR_ROLL_DAYS
				? writtenYear + 1
				: writtenYear;
		return realDay(year, month, date) ? [isoDay(year, month, date)] : [];
	});
}

const PAST_VERB: Record<string, string> = {
	attend: "attended",
	"make it": "made it",
	join: "joined",
	come: "came",
	meet: "met",
	tour: "toured",
	visit: "visited",
};

const pastVerb = (_: string, verb: string) =>
	PAST_VERB[verb.toLowerCase()] ?? verb;

const PAST_TENSE: [RegExp, typeof pastVerb][] = [
	[
		/\bconfirmed (?:that )?(?:they|he|she|we|you) (?:could|can|would|will) (attend|make it|join|come)\b/gi,
		pastVerb,
	],
	[
		/\b(?:will|plans? to|planning to|(?:is|are) going to) (attend|meet|tour|visit|join|come)\b/gi,
		pastVerb,
	],
	[
		/\b(?:(?:is|was|are|were) )?(?:scheduled|planned|set|booked|slated|confirmed) (?:for|on)\b/gi,
		() => "held",
	],
	[/\bupcoming /gi, () => ""],
];

// Text written before an event keeps its plans; once every day it names has
// passed, the same plan reads as done.
function settled(text: string, written: Text, today: string) {
	const days = mentionedDays(text, written ?? today);
	if (!days.length || days.some((day) => day >= today)) return text;
	return PAST_TENSE.reduce(
		(line, [pattern, replacement]) => line.replace(pattern, replacement),
		text,
	);
}

function standing({ cohort, outcome, parked, phase_label }: DealSummaryFacts) {
	if (outcome === "lost" || cohort === "lost") return "Lost";
	if (cohort === "closed_won") return "Closed";
	if (parked) return "Parked";
	return phase_label?.trim() ? "" : null;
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

type Signal = { kind: "offer" | "step" | "deadline"; text: string };

function headlineSignal(facts: DealSummaryFacts): Signal | null {
	const accepted = facts.offers.find(({ status }) => status === "accepted");
	if (accepted)
		return {
			kind: "offer",
			text: accepted.from_party_name
				? `Offer from ${accepted.from_party_name} accepted`
				: "Offer accepted",
		};
	const open = facts.offers.filter(({ status }) => status === "open");
	if (open.length === 1 && open[0]?.from_party_name)
		return {
			kind: "offer",
			text: `Open offer from ${open[0].from_party_name}`,
		};
	if (open.length)
		return { kind: "offer", text: plural(open.length, "open offer") };
	const [step] = openSteps(facts);
	if (step?.overdue) return { kind: "step", text: `Overdue: ${step.title}` };
	const date = facts.next_critical_date;
	if (date?.due_on)
		return {
			kind: "deadline",
			text: dueLabel(date.kind, date.due_on, facts.today),
		};
	return step ? { kind: "step", text: `Next: ${step.title}` } : null;
}

// What comes next, minus whatever the headline already says.
function contextLine(facts: DealSummaryFacts, signal: Signal | null) {
	const [step] = openSteps(facts);
	const date = facts.next_critical_date;
	const parts = [
		signal?.kind !== "step" && step
			? `Next: ${step.title}${step.due_on ? `, due ${shortDay(step.due_on, facts.today)}` : ""}`
			: null,
		signal?.kind !== "deadline" && date?.due_on
			? dueLabel(date.kind, date.due_on, facts.today)
			: null,
	].filter((part) => part !== null);
	return parts.length ? parts.join(" · ") : null;
}

type EmailEntry = Extract<DealCorrespondence, { kind: "email" }>;

const firstLine = (text: Text) => text?.trim().split("\n")[0]?.trim() ?? "";

// A capital and at most one lowercase letter before the stop is a title
// such as "Dr." or "St.", not a sentence end.
const SENTENCE_END = /(?<![A-Z][a-z]?)[.!?]+\s+(?=[A-Z])/;

/** The first sentence of the first line, without its end mark. */
function lead(text: Text, max: number) {
	const [first = ""] = firstLine(text).split(SENTENCE_END);
	return clip(first.replace(/[.!?]+$/, ""), max);
}

const LOWER_STARTS =
	/^(The|A|An|We|They|She|He|It|This|That|There|Our|Their|Client|Landlord|Tenant)\b/;

// Quoted source text joins mid-sentence: lower a common opening word,
// leaving names and acronyms as written.
function clause(text: Text, written: Text, today: string) {
	const line = settled(lead(text, CLAUSE_MAX), written, today);
	return LOWER_STARTS.test(line)
		? line.charAt(0).toLowerCase() + line.slice(1)
		: line;
}

const stamp = (time: Text) => (time ? Date.parse(time) : Number.NaN);
const arcStart = (today: string) => Date.parse(today) - ARC_DAYS * DAY_MS;

type Beat = { at: number; text: string };

function beat(
	time: Text,
	today: string,
	describe: (day: string, ahead: boolean) => string,
): Beat | null {
	const at = stamp(time);
	if (!time || Number.isNaN(at)) return null;
	const day = time.slice(0, 10);
	return { at, text: describe(shortDay(day, today), day >= today) };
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

function tourBeat({ properties, today }: DealSummaryFacts) {
	const latest = latestBy(properties, ({ toured_at }) => toured_at);
	if (!latest?.toured_at) return null;
	const day = latest.toured_at.slice(0, 10);
	const visited = properties
		.filter(({ toured_at }) => toured_at?.slice(0, 10) === day)
		.map(({ name, address }) => name ?? address);
	return beat(
		latest.toured_at,
		today,
		(on) => `Toured ${listed(visited)} ${on}`,
	);
}

const normalized = (text?: Text) =>
	text?.trim().toLowerCase().replace(/\s+/g, " ") ?? "";

function emailSender(email: EmailEntry, facts: DealSummaryFacts) {
	const contacts = [
		...facts.participants,
		{
			name: facts.client_name,
			email: facts.client_email,
			role: "client",
			actor: null,
		},
	];
	const address = normalized(email.sender);
	const name = normalized(email.sender_name);
	const contact =
		contacts.find((item) => address && normalized(item.email) === address) ??
		contacts.find((item) => name && normalized(item.name) === name);
	const partner = contact?.actor ?? name;
	if (partner === "joe" || partner === "dell") return capitalize(partner);
	const role = normalized(contact?.role);
	return role
		? role
				.split(/[_\s]+/)
				.map(capitalize)
				.join(" ")
		: email.sender_name?.trim() || email.sender;
}

const centralDate = new Intl.DateTimeFormat("en-CA", {
	timeZone: "America/Chicago",
});
const weekday = new Intl.DateTimeFormat("en-US", {
	weekday: "long",
	timeZone: "UTC",
});

function emailWhen(day: string, today: string) {
	const diff = daysUntil(today, day);
	if (diff === 0) return "today";
	if (diff === -1) return "yesterday";
	return diff >= -6 && diff <= -2
		? `on ${weekday.format(Date.parse(day))}`
		: `on ${shortDay(day, today)}`;
}

const streetTypes: Record<string, string> = {
	avenue: "ave",
	street: "st",
	road: "rd",
	boulevard: "blvd",
	drive: "dr",
	lane: "ln",
	parkway: "pkwy",
	highway: "hwy",
};

const street = (address?: string) =>
	normalized(address).replace(/\b[a-z]+\.?(?=,|$)/, (word) => {
		const type = word.replace(/\.$/, "");
		return streetTypes[type] ?? type;
	});

function emailTopic(
	subject: string,
	properties: DealSummaryFacts["properties"],
) {
	const clean = subject.trim().replace(/^(?:(?:re|fwd?)\s*:\s*)+/i, "");
	const [, prefix, rest] = /^(.+?)(?:\s+[-–—|]|:)\s+(.+)$/.exec(clean) ?? [];
	const key = normalized(prefix);
	const location = street(prefix);
	const known =
		rest &&
		properties.some(
			({ name, address }) =>
				normalized(name) === key ||
				street(address) === location ||
				street(address.split(",")[0]) === location,
		);
	const topic = known ? rest : clean;
	if (
		topic !== topic.toUpperCase() &&
		!/^(?:[A-Z][a-z]+ ){2,}[A-Z][a-z]+$/.test(topic)
	)
		return topic;
	return capitalize(
		topic.replace(/\b[A-Za-z]+\b/g, (word) =>
			/^(?:LOI|PSA|TI|HVAC)$/.test(word) ? word : word.toLowerCase(),
		),
	);
}

function emailLine(email: EmailEntry, facts: DealSummaryFacts, max: number) {
	const day = centralDate.format(new Date(email.happened_at));
	const from = `from ${emailSender(email, facts)} ${emailWhen(day, facts.today)}`;
	const summary = settled(lead(email.summary, CLAUSE_MAX), day, facts.today);
	const topic = summary || emailTopic(email.subject, facts.properties);
	if (!topic) return clip(`Email ${from}`, max);
	const suffix = summary ? ` (email ${from})` : ` emailed ${from}`;
	return clip(clip(topic, Math.max(1, max - suffix.length)) + suffix, max);
}

function emailBeat(facts: DealSummaryFacts) {
	const email = facts.correspondence.find((entry) => entry.kind === "email");
	return email
		? beat(email.happened_at, facts.today, () =>
				emailLine(email, facts, HEADLINE_MAX),
			)
		: null;
}

function meetingBeat({ correspondence, today }: DealSummaryFacts) {
	const meeting = correspondence.find(
		(entry) => entry.kind === "meeting" && !entry.properties?.length,
	);
	if (meeting?.kind !== "meeting") return null;
	const title = clause(meeting.title, meeting.happened_at, today);
	return beat(meeting.happened_at, today, (on, ahead) =>
		ahead
			? `Meeting planned for ${on}${title ? `: ${title}` : ""}`
			: `Met ${on}${title ? ` about ${title}` : ""}`,
	);
}

function callBeat({ activities, today }: DealSummaryFacts) {
	const call = latestBy(
		activities.filter(({ kind }) => kind === "call"),
		({ occurred_at }) => occurred_at,
	);
	if (!call) return null;
	const about = clause(call.summary, call.occurred_at, today);
	return beat(
		call.occurred_at,
		today,
		(on) => `Call ${on}${about ? ` about ${about}` : ""}`,
	);
}

function noteBeat({ thread, today }: DealSummaryFacts) {
	const note = latestBy(
		thread.filter(
			({ origin, text }) => origin === "partner" && lead(text, CLAUSE_MAX),
		),
		({ created_at }) => created_at,
	);
	if (!note) return null;
	const who = note.actor ? capitalize(note.actor) : "A partner";
	return beat(
		note.created_at,
		today,
		(on) => `${who} noted ${on}: ${clause(note.text, note.created_at, today)}`,
	);
}

function offerBeat({ offers, today }: DealSummaryFacts) {
	const offer = latestBy(offers, ({ offered_at }) => offered_at);
	if (!offer) return null;
	const from = offer.from_party_name ?? "the other side";
	return beat(offer.offered_at, today, (on) =>
		offer.status === "accepted"
			? `${offer.from_party_name ?? "The other side"}'s offer accepted ${on}`
			: offer.round && offer.round > 1
				? `Round ${offer.round} offer from ${from} ${on}`
				: `Offer from ${from} ${on}`,
	);
}

function movement(facts: DealSummaryFacts) {
	const beats = [
		tourBeat(facts),
		emailBeat(facts),
		meetingBeat(facts),
		callBeat(facts),
		noteBeat(facts),
		offerBeat(facts),
	].filter((entry) => entry !== null);
	const cutoff = arcStart(facts.today);
	return beats
		.filter(({ at }) => at >= cutoff)
		.sort((a, b) => b.at - a.at)
		.slice(0, ARC_BEATS)
		.map(({ text }) => text);
}

// Link captures are filing records, not something anyone said.
const LINK_CAPTURE = /^links from /i;

function lastNote(facts: DealSummaryFacts) {
	const { thread, correspondence, activities, today } = facts;
	const notes = thread
		.filter(
			({ origin, text }) =>
				origin === "partner" &&
				lead(text, CLAUSE_MAX) &&
				!LINK_CAPTURE.test(firstLine(text)),
		)
		.map(({ text, created_at }) => ({
			kind: "note" as const,
			happened_at: created_at,
			text,
		}));
	const calls = activities
		.filter(({ kind }) => kind === "call")
		.map(({ occurred_at, summary }) => ({
			kind: "call" as const,
			happened_at: occurred_at,
			text: summary && `Call about ${lead(summary, NOTE_MAX)}`,
		}));
	const latest = latestBy(
		[...notes, ...correspondence, ...calls],
		({ happened_at }) => happened_at,
	);
	const at = latest?.happened_at;
	if (!latest || !at || stamp(at) < arcStart(today)) return null;
	if (latest.kind === "email") return emailLine(latest, facts, NOTE_MAX);
	const day = at.slice(0, 10);
	const on = shortDay(day, today);
	const line = settled(
		lead(latest.kind === "meeting" ? latest.title : latest.text, NOTE_MAX),
		at,
		today,
	);
	if (latest.kind === "meeting")
		return `${line || "Meeting"} ${day < today ? "held" : "planned for"} ${on}`;
	if (!line) return `Call (${on})`;
	const text = capitalize(line);
	return mentionedDays(line, at).length ? text : `${text} (${on})`;
}

function waitingOn(facts: DealSummaryFacts): DealSummaryBrief["waiting_on"] {
	const [holder] = facts.holders;
	if (holder)
		return {
			role: "",
			name: holder.display_name,
			reason: "Proposal to review",
		};
	const step = openSteps(facts).find(({ owner }) => owner);
	return step?.owner
		? { role: "", name: capitalize(step.owner), reason: step.title }
		: null;
}

function openIssues(facts: DealSummaryFacts) {
	const date = facts.next_critical_date;
	const urgent =
		date?.due_on && daysUntil(facts.today, date.due_on) <= URGENT_DAYS
			? dueLabel(date.kind, date.due_on, facts.today)
			: null;
	const issues = [
		facts.attention?.reason ?? null,
		...openSteps(facts)
			.filter(({ overdue }) => overdue)
			.map(
				({ title, due_on }) =>
					`${title} was due ${shortDay(due_on ?? "", facts.today)}`,
			),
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

function withoutLiveWork(facts: DealSummaryFacts): DealSummaryFacts {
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
	const facts = active ? given : withoutLiveWork(given);
	const state = standing(facts);
	const moves = movement(facts);
	const synthesized = moves.length > 0 || hasSignals(facts);
	if (state === null && !synthesized) return null;
	const signal = headlineSignal(facts);
	const top = signal?.text ?? (active ? moves[0] : undefined);
	const headline = [state, top].filter(Boolean).join(" · ");
	const context_line = contextLine(facts, signal);
	return {
		headline: clip(headline || QUIET, HEADLINE_MAX),
		narrative: moves.length
			? `${moves.join(". ")}.`
			: `${context_line ?? QUIET}.`,
		last_note: lastNote(facts),
		context_line,
		waiting_on: active ? waitingOn(facts) : null,
		open_issues: active ? openIssues(facts) : [],
		updated_at: newest(facts.signal_times) || newest([facts.today]),
		source: synthesized ? "synthesized" : "fallback",
	};
}

const repeatKey = (origin: NonNullable<DealNote["origin"]>, line: string) =>
	`${origin}:${line.toLowerCase()}`;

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

export function noteDigests(thread: DealNote[]): DealNoteDigest[] {
	const notes = thread.flatMap(
		({ id, text, created_at, origin = "system" }) => {
			const line = firstLine(text);
			return id && line ? [{ id, line, created_at, origin }] : [];
		},
	);
	const repeats = Map.groupBy(
		notes.filter(({ origin }) => origin !== "partner"),
		({ origin, line }) => repeatKey(origin, line),
	);
	const groups: { key: string; repeated: boolean; notes: typeof notes }[] = [];
	for (const note of notes) {
		const repeat = repeatKey(note.origin, note.line);
		const repeated = (repeats.get(repeat)?.length ?? 0) > 1;
		const key = repeated
			? `same:${repeat}`
			: note.origin === "ai_import"
				? `day:${note.created_at?.slice(0, 10)}`
				: `note:${note.id}`;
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
