import { sql } from "kysely";

export type MailDirection = "inbound" | "sent";
/** A promise binds the email's sender. A request binds its recipient. */
export type Speech = "promise" | "request";
type Obligor = "partner" | "counterparty";
export type Due = { on: string } | { ask: string };

export type Commitment = {
	owes: Obligor;
	move: "answer" | "chase";
	what: string;
	quote: string;
	due: Due | null;
	hold_until: string | null;
};

function obligor(direction: MailDirection, speech: Speech): Obligor {
	return (speech === "promise") === (direction === "inbound")
		? "counterparty"
		: "partner";
}

const promiseForm =
	/\b(?:i|we)(?:'ll|’ll| will| shall| am going to| are going to)\b/i;
const requestForm =
	/^\W*(?:please|kindly|can you|could you|would you|will you|let me know)\b/i;

/** The form a quote clearly takes, or null when its wording alone cannot tell. */
function quotedSpeech(quote: string): Speech | null {
	const promise = promiseForm.test(quote);
	const request = requestForm.test(quote);
	if (promise === request) return null;
	return promise ? "promise" : "request";
}

const DAY = 86_400_000;
const weekdays = [
	"sunday",
	"monday",
	"tuesday",
	"wednesday",
	"thursday",
	"friday",
	"saturday",
];
const months = [
	"january",
	"february",
	"march",
	"april",
	"may",
	"june",
	"july",
	"august",
	"september",
	"october",
	"november",
	"december",
];

const shift = (day: string, days: number) =>
	new Date(Date.parse(day) + days * DAY).toISOString().slice(0, 10);
const weekdayOf = (day: string) => new Date(Date.parse(day)).getUTCDay();
const named = (names: string[], word: string) =>
	names.findIndex((name) => word.length >= 3 && name.startsWith(word));

function calendarDay(year: number, month: number, day: number) {
	const date = new Date(Date.UTC(year, month, day));
	return date.getUTCMonth() === month && date.getUTCDate() === day
		? date.toISOString().slice(0, 10)
		: null;
}

function monthDay(said: string, sentOn: string) {
	const words = /^([a-z]+) (\d{1,2})(?:st|nd|rd|th)?(?: (\d{4}))?$/.exec(said);
	const digits = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/.exec(said);
	const month = words?.[1]
		? named(months, words[1])
		: digits
			? Number(digits[1]) - 1
			: -1;
	const day = Number(words?.[2] ?? digits?.[2]);
	const stated = words?.[3] ?? digits?.[3];
	if (stated) return calendarDay(Number(stated), month, day);
	const year = Number(sentOn.slice(0, 4));
	const thisYear = calendarDay(year, month, day);
	return thisYear && thisYear < sentOn
		? calendarDay(year + 1, month, day)
		: thisYear;
}

function resolvedDay(said: string, sentOn: string) {
	const weekday = weekdayOf(sentOn);
	if (/^(?:today|tonight|eod|end of (?:the )?day)$/.test(said)) return sentOn;
	if (said === "tomorrow") return shift(sentOn, 1);
	if (/^(?:week|eow|end of (?:the )?week)$/.test(said))
		return weekday >= 1 && weekday <= 5 ? shift(sentOn, 5 - weekday) : null;
	if (said === "next week") return shift(sentOn, ((8 - weekday) % 7 || 7) + 4);
	const dayIndex = named(weekdays, said);
	if (dayIndex >= 0) {
		const ahead = (dayIndex - weekday + 7) % 7;
		return ahead ? shift(sentOn, ahead) : null;
	}
	if (/^\d{4}-\d{2}-\d{2}$/.test(said))
		return calendarDay(
			Number(said.slice(0, 4)),
			Number(said.slice(5, 7)) - 1,
			Number(said.slice(8)),
		);
	return monthDay(said, sentOn);
}

/** Resolves a stated date against the Central day the email was sent, or keeps it to ask about. */
export function resolveDue(phrase: string, sentOn: string): Due {
	const said = phrase
		.toLowerCase()
		.replace(/[.,!]/g, "")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/^(?:(?:by|on|this) )+/, "");
	const on = resolvedDay(said, sentOn);
	return on ? { on } : { ask: phrase.trim() };
}

/** Reads who owes what from one email, or null when the quote contradicts the stated speech. */
export function readCommitment(
	mail: { direction: MailDirection; sentOn: string; today: string },
	said: { speech: Speech; what: string; quote: string; due: string | null },
): Commitment | null {
	const form = quotedSpeech(said.quote);
	if (form && form !== said.speech) return null;
	if (said.due && !said.quote.toLowerCase().includes(said.due.toLowerCase()))
		return null;
	const owes = obligor(mail.direction, said.speech);
	const due = said.due ? resolveDue(said.due, mail.sentOn) : null;
	const held =
		owes === "counterparty" && due && "on" in due && due.on >= mail.today;
	return {
		owes,
		move: owes === "partner" ? "answer" : "chase",
		what: said.what,
		quote: said.quote,
		due,
		hold_until: held ? shift(due.on, 1) : null,
	};
}

const autoReplySubject = String.raw`^\s*(automatic reply|auto[- ]?(reply|response)|autoreply|out of (the )?office|ooo\M|away from (the |my )?office)`;
const autoReplyBody = String.raw`\m(i am|i'm|i’m) currently (out of (the )?office|away from (the |my )?(office|desk)|on (vacation|leave|pto))|this is an auto(mated|matic)[- ]?(reply|response|message)`;

/** An out-of-office or automatic response, which never answers or makes a request. */
export const autoReply = (email: string) => sql<boolean>`(
	${sql.ref(`${email}.subject`)} ~* ${autoReplySubject}
	or left(coalesce(${sql.ref(`${email}.authored`)}, ${sql.ref(`${email}.body`)}), 2000) ~* ${autoReplyBody}
)`;
