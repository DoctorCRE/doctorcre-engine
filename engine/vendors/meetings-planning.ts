import type { VendorMeetingCandidate } from "../../shared/directory.ts";
import type {
	MeetingPlanning,
	MeetingStatus,
} from "../../shared/vendor-meetings.ts";
import { contactSummary } from "../leads/follow-up-reads.ts";

export type PlanningContext = Pick<
	MeetingPlanning,
	"territories" | "last_contact" | "open_steps" | "cadence" | "quiet_follow_up"
>;

type Opening = { start: string; end: string };
const HALF_HOUR = 30 * 60_000;
const localTime = new Intl.DateTimeFormat("en-US", {
	timeZone: "America/Chicago",
	weekday: "short",
	hour: "numeric",
	hourCycle: "h23",
});
const requestTime = new Intl.DateTimeFormat("en-US", {
	timeZone: "America/Chicago",
	weekday: "long",
	month: "short",
	day: "numeric",
	hour: "numeric",
	minute: "2-digit",
});

export function meetingOpening(openings: Opening[]) {
	for (const { start, end } of openings) {
		const rounded = Math.ceil(Date.parse(start) / HALF_HOUR) * HALF_HOUR;
		const until = Date.parse(end);
		for (let time = rounded; time + HALF_HOUR <= until; time += HALF_HOUR) {
			const local = localTime.formatToParts(time);
			const day = local.find(({ type }) => type === "weekday")?.value;
			const hour = Number(local.find(({ type }) => type === "hour")?.value);
			if (day !== "Sat" && day !== "Sun" && hour >= 9 && hour < 17)
				return new Date(time).toISOString();
		}
	}
	return null;
}

export function meetingPlan(
	candidate: VendorMeetingCandidate,
	context: PlanningContext,
	status: MeetingStatus,
	opening: string | null,
): MeetingPlanning {
	const { last_contact: last, open_steps, territories } = context;
	const summary =
		last &&
		contactSummary({
			last_contact_kind: last.kind,
			last_contact_summary: last.summary,
		});
	const evidence = { ...context, last_contact: last && { ...last, summary } };
	if (status !== "ready")
		return { ...evidence, status, draft: null, suggested_time: null };

	const name = candidate.contact?.name.trim().split(/\s+/)[0];
	const market = territories.find(({ has_office }) => has_office)?.name;
	const coverage = candidate.service_coverage;
	const route = market
		? `I’m planning visits in ${market} and would like to meet while I’m there.`
		: coverage
			? `I’d like to set up a quick call about your coverage in ${coverage}.`
			: "I’d like to set up a quick call.";
	const when = opening
		? `Would ${requestTime.format(Date.parse(opening))} Central work for 30 minutes?`
		: "What time works for you?";
	const topics = [
		summary,
		...open_steps.map(({ what }) => what),
		candidate.reason,
	].flatMap((text) => (text ? [text] : []));
	const discussion = topics.length
		? `Here’s what I’d like to cover:\n${[...new Set(topics)].map((topic) => `- ${topic}`).join("\n")}`
		: "I’d like to hear what work you’re taking on and where you can help.";
	return {
		...evidence,
		status,
		suggested_time: opening,
		draft: {
			subject: coverage
				? `Quick meeting about ${market ?? coverage}`
				: "Quick meeting",
			body: [
				name ? `Hi ${name},` : "Hi,",
				`${route} ${when}`,
				discussion,
				"Thanks",
			].join("\n\n"),
		},
	};
}
