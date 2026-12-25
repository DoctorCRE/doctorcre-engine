import {
	type StripMark,
	type StripMonth,
	stripLength,
	stripMarks,
} from "../../shared/relationships-ref.ts";

const eventKinds = [
	{ kind: "referral", mark: "referral", one: "referral", many: "referrals" },
	{ kind: "contact", mark: "contact", one: "contact", many: "contacts" },
	{ kind: "offer", mark: "offer", one: "offer", many: "offers" },
	{ kind: "choice", mark: "offer", one: "choice", many: "choices" },
	{ kind: "thanks", mark: "outcome", one: "thank-you", many: "thank-yous" },
	{ kind: "reply", mark: "outcome", one: "reply", many: "replies" },
] as const satisfies {
	kind: string;
	mark: StripMark;
	one: string;
	many: string;
}[];
/** What happened on one Central day. */
export type StripEvent = {
	kind: (typeof eventKinds)[number]["kind"];
	on: string;
	count: number;
};

const list = new Intl.ListFormat("en-US");
const monthName = new Intl.DateTimeFormat("en-US", {
	month: "long",
	year: "numeric",
	timeZone: "UTC",
});

const monthsThrough = (today: string) =>
	Array.from({ length: stripLength }, (_, index) => {
		const month = new Date(`${today.slice(0, 7)}-01T00:00Z`);
		month.setUTCMonth(month.getUTCMonth() - stripLength + 1 + index);
		return month;
	});

/** The Central month of `today` and the 23 before it, oldest first. */
export function stripOf(
	today: string,
	events: readonly StripEvent[],
): StripMonth[] {
	const byMonth = Map.groupBy(events, ({ on }) => on.slice(0, 7));
	return monthsThrough(today).map((start) => {
		const month = start.toISOString().slice(0, 7);
		const happened = eventKinds.flatMap(({ kind, mark, one, many }) => {
			const count = (byMonth.get(month) ?? [])
				.filter((event) => event.kind === kind)
				.reduce((total, event) => total + event.count, 0);
			return count
				? [{ mark, text: `${count} ${count === 1 ? one : many}` }]
				: [];
		});
		const words = list.format(happened.map(({ text }) => text));
		return {
			month,
			marks: stripMarks.filter((mark) =>
				happened.some((event) => event.mark === mark),
			),
			summary: `${monthName.format(start)}: ${words || "nothing on record"}.`,
		};
	});
}
