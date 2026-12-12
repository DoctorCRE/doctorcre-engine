import type { StepCreateReceipt, StepCreateRequest } from "./deals.ts";
import type { SearchRecords } from "./search.ts";

type Cadence = NonNullable<StepCreateRequest["repeat_cadence"]>;
type Role = SearchRecords["parties"][number]["roles"][number];

export type CaptureProposal =
	| { kind: "note"; text: string }
	| {
			kind: "task";
			text: string;
			due_on: string | null;
			repeat_cadence: Cadence | null;
	  }
	| {
			kind: "private_reminder";
			text: string;
			due_on: string | null;
			repeat_cadence: Cadence | null;
	  }
	| { kind: "date_review"; text: string };

export type CaptureSubject = {
	kind: "deal" | "party";
	id: string;
	name: string;
	roles: Role[];
	city: string | null;
};

export type CaptureSubjects =
	| { status: "none" }
	| { status: "one"; subject: CaptureSubject }
	| { status: "choose"; subjects: CaptureSubject[] };

export type CaptureTarget =
	| { scope: "private" }
	| { scope: "record"; subject: CaptureSubject };

type SubjectKey = { deal_id: string } | { party_id: string };

export type CaptureSave =
	| { route: "none" }
	| { route: "needs-due-date" }
	| { route: "critical-date"; text: string }
	| {
			route: "next-steps";
			body: {
				what: string;
				due_on?: string;
				repeat_cadence?: Cadence;
			} & SubjectKey;
	  }
	| {
			route: "activities";
			body: { kind: "note"; summary: string; about: SubjectKey[] };
	  };

const undoReason = "Undone from Quick Add";

const nameKey = (name: string) =>
	name.trim().replace(/\s+/g, " ").toLowerCase();

export function resolveCaptureSubject(
	records: Pick<SearchRecords, "parties" | "deals">,
	name: string,
): CaptureSubjects {
	const key = nameKey(name);
	const subjects: CaptureSubject[] = [
		...records.parties
			.filter((party) => nameKey(party.name) === key)
			.map(({ id, name, roles, city }) => ({
				kind: "party" as const,
				id,
				name,
				roles,
				city,
			})),
		...records.deals
			.filter((deal) => nameKey(deal.name) === key)
			.map(({ id, name }) => ({
				kind: "deal" as const,
				id,
				name,
				roles: [],
				city: null,
			})),
	];
	const [first, ...rest] = subjects;
	if (!first) return { status: "none" };
	return rest.length
		? { status: "choose", subjects }
		: { status: "one", subject: first };
}

// Only an unambiguous match or the partner's own pick attaches; never the first of several.
export function selectSubject(
	found: CaptureSubjects,
	chosen?: string,
): CaptureSubject | null {
	if (found.status === "one") return found.subject;
	if (found.status === "choose")
		return found.subjects.find((subject) => subject.id === chosen) ?? null;
	return null;
}

// A personal reminder stays with the partner until they file it onto a record themselves.
export function defaultTarget(
	proposal: CaptureProposal,
	subject: CaptureSubject | null,
): CaptureTarget | null {
	if (proposal.kind === "private_reminder") return { scope: "private" };
	return subject ? { scope: "record", subject } : null;
}

const key = (subject: CaptureSubject): SubjectKey =>
	subject.kind === "deal" ? { deal_id: subject.id } : { party_id: subject.id };

export function planSave(
	proposal: CaptureProposal,
	target: CaptureTarget,
): CaptureSave {
	if (proposal.kind === "date_review")
		return { route: "critical-date", text: proposal.text };
	if (target.scope === "private") return { route: "none" };
	const subject = key(target.subject);
	if (proposal.kind !== "note" && proposal.repeat_cadence && !proposal.due_on)
		return { route: "needs-due-date" };
	if (proposal.kind === "note")
		return {
			route: "activities",
			body: { kind: "note", summary: proposal.text, about: [subject] },
		};
	return {
		route: "next-steps",
		body: {
			what: proposal.text,
			...subject,
			...(proposal.due_on && { due_on: proposal.due_on }),
			...(proposal.repeat_cadence && {
				repeat_cadence: proposal.repeat_cadence,
			}),
		},
	};
}

// Undo names the version the capture wrote, so any newer edit makes the Engine refuse it.
export function undoRequest(
	receipt: Pick<StepCreateReceipt, "next_step_id" | "change_id">,
) {
	if (receipt.change_id === null) return null;
	return {
		path: `next-steps/${receipt.next_step_id}/end`,
		body: {
			resolution: "cancelled" as const,
			reason: undoReason,
			base_version: receipt.change_id,
		},
	};
}

const cadenceCues: [RegExp, Cadence][] = [
	[
		/\b(?:every (?:2|two|other) weeks?|every other week|bi-?weekly)\b/i,
		"every_2_weeks",
	],
	[/\b(?:every|each) week\b|\bweekly\b/i, "every_week"],
	[/\b(?:every|each) month\b|\bmonthly\b/i, "every_month"],
	[/\b(?:every|each) quarter\b|\bquarterly\b/i, "every_quarter"],
	[/\b(?:every|each) year\b|\byearly\b|\bannually\b/i, "every_year"],
];
const calendarDate = (value: string) => {
	const time = Date.parse(`${value}T00:00:00Z`);
	return (
		Number.isFinite(time) && new Date(time).toISOString().startsWith(value)
	);
};
const privateCue =
	/^(?:(?:private|personal)\s*[:-]|remind me(?: to)?\b|note to self\s*[:-]?)\s*/i;
const noteCue = /^note\s*[:-]\s*/i;
const taskCue = /^(?:task|to-?do)\s*[:-]\s*/i;
const reviewCue =
	/^(?:review|check|confirm)\b.*\b(?:critical date|deadline|expiration|expires)\b/i;
const listMarker = /^\s*(?:\d+[.)]|[-*•])\s+/;

function propose(line: string): CaptureProposal {
	const listed = listMarker.test(line);
	let text = line.replace(listMarker, "").trim();
	const isPrivate = privateCue.test(text);
	const isNote = noteCue.test(text);
	const isTask = taskCue.test(text);
	text = text
		.replace(privateCue, "")
		.replace(noteCue, "")
		.replace(taskCue, "")
		.trim();
	if (isNote) return { kind: "note", text };
	if (!isPrivate && reviewCue.test(text)) return { kind: "date_review", text };
	const repeat_cadence =
		cadenceCues.find(([cue]) => cue.test(text))?.[1] ?? null;
	const dated = text.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0];
	const due_on = dated && calendarDate(dated) ? dated : null;
	if (isPrivate)
		return { kind: "private_reminder", text, due_on, repeat_cadence };
	if (isTask || listed || repeat_cadence || due_on)
		return { kind: "task", text, due_on, repeat_cadence };
	return { kind: "note", text };
}

export function proposeCapture(dictation: string): CaptureProposal[] {
	return dictation
		.split(/[\n;]+/)
		.map((line) => line.trim())
		.filter(Boolean)
		.map(propose);
}
