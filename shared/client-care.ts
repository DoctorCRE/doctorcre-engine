// Care after a won lease: move-in, the 90-day check-in and the closing anniversary.
// Every prompt here is a draft a partner copies; nothing is sent.

const CHECK_IN_DAYS = 90;
// Move-in and check-in care covers leases closed within the past year.
const CARE_DAYS = 365;
// The testimonial and referral asks ride with a check-in this close or past.
const ASK_LEAD_DAYS = 14;

const DAY_MS = 86_400_000;
const lastDay = Date.parse("9999-12-31T00:00:00Z");

function addCalendarDays(day: string, days: number): string | null {
	const time = Date.parse(`${day}T00:00:00Z`) + days * DAY_MS;
	return time <= lastDay ? new Date(time).toISOString().slice(0, 10) : null;
}

export const checkInAfter = (movedInOn: string) =>
	addCalendarDays(movedInOn, CHECK_IN_DAYS);

export type CareHold =
	| { reason: "do_not_contact" }
	| { reason: "quiet_period"; until_on: string };

export type CareFacts = {
	today: string;
	closed_on: string;
	lease: boolean;
	move_in: {
		recorded_on: string | null;
		target_on: string | null;
		skipped: boolean;
	};
	check_in: { done: boolean; skipped: boolean; target_on: string | null };
	anniversary: { on: string; years: number } | null;
	hold: CareHold | null;
};

// A forecast move-in is the partners' target, never a promise to the client.
type MoveIn =
	| { basis: "recorded"; on: string }
	| { basis: "forecast"; on: string }
	| { basis: "unknown"; on: null };

type CheckIn = { basis: "target" | "from_move_in"; on: string };

export type CarePrompt =
	| "move_in_questions"
	| "punch_list"
	| "check_in"
	| "testimonial"
	| "referral"
	| "anniversary_note";

export type Care = {
	move_in: MoveIn | null;
	check_in: CheckIn | null;
	anniversary: { on: string; years: number } | null;
	held: CareHold | null;
	prompts: CarePrompt[];
};

function moveInOf({ move_in }: CareFacts): MoveIn {
	if (move_in.recorded_on)
		return { basis: "recorded", on: move_in.recorded_on };
	if (move_in.target_on) return { basis: "forecast", on: move_in.target_on };
	return { basis: "unknown", on: null };
}

function checkInOf(facts: CareFacts, moveIn: MoveIn): CheckIn | null {
	if (facts.check_in.target_on)
		return { basis: "target", on: facts.check_in.target_on };
	const on = moveIn.basis === "recorded" ? checkInAfter(moveIn.on) : null;
	return on ? { basis: "from_move_in", on } : null;
}

function leaseCare(facts: CareFacts) {
	const recent =
		(addCalendarDays(facts.closed_on, CARE_DAYS) ?? facts.today) >= facts.today;
	if (!facts.lease || !recent || facts.move_in.skipped) return null;
	const moveIn = moveInOf(facts);
	const checkIn = checkInOf(facts, moveIn);
	if (moveIn.basis !== "recorded")
		return {
			moveIn,
			checkIn,
			prompts: ["move_in_questions"] satisfies CarePrompt[],
		};
	const asking =
		!checkIn ||
		(addCalendarDays(facts.today, ASK_LEAD_DAYS) ?? facts.today) >= checkIn.on;
	return {
		moveIn,
		checkIn,
		prompts: (asking
			? ["punch_list", "check_in", "testimonial", "referral"]
			: ["punch_list", "check_in"]) satisfies CarePrompt[],
	};
}

// Callers pass only closed-won deals; a lost deal has no care, and a finished
// or skipped check-in closes the client's care.
export function careOf(facts: CareFacts): Care | null {
	if (facts.check_in.done || facts.check_in.skipped) return null;
	const lease = leaseCare(facts);
	if (!lease && !facts.anniversary) return null;
	const prompts: CarePrompt[] = [
		...(lease?.prompts ?? []),
		...(facts.anniversary ? (["anniversary_note"] as const) : []),
	];
	return {
		move_in: lease?.moveIn ?? null,
		check_in: lease?.checkIn ?? null,
		anniversary: facts.anniversary,
		held: facts.hold,
		prompts: facts.hold ? [] : prompts,
	};
}

export type DraftNames = {
	deal_name: string;
	partner: string | null;
	anniversary_years: number | null;
};

const greeting = "Hi,";
const signOff = (partner: string | null) =>
	partner ? ["", "Thanks,", partner] : ["", "Thanks"];

const PUNCH_LIST = [
	"Keys, access cards and alarm codes handed over",
	"Heating, cooling, plumbing and electrical working",
	"Signage up and suite number posted",
	"Landlord build-out items finished",
	"Certificate of occupancy on file",
] as const;

const MOVE_IN_QUESTIONS = [
	"Is your move-in date still on track?",
	"Do you have keys and building access?",
	"Are utilities, phone and internet set up?",
	"Is anything from the build-out still open?",
] as const;

const bullets = (lines: readonly string[]) => lines.map((line) => `- ${line}`);

export const CARE_LABELS: Record<CarePrompt, string> = {
	move_in_questions: "Move-in questions",
	punch_list: "Build-out punch list",
	check_in: "90-day check-in",
	testimonial: "Testimonial request",
	referral: "Referral request",
	anniversary_note: "Anniversary note",
};

export function careDraft(prompt: CarePrompt, names: DraftNames): string {
	const place = names.deal_name;
	const lines: Record<CarePrompt, string[]> = {
		move_in_questions: [
			greeting,
			"",
			`Checking in as you get ready to move into ${place}.`,
			...bullets(MOVE_IN_QUESTIONS),
		],
		punch_list: [
			greeting,
			"",
			`Now that you are in ${place}, is anything still open on this list?`,
			...bullets(PUNCH_LIST),
		],
		check_in: [
			greeting,
			"",
			`It has been about three months since you moved into ${place}. How is the space working for your practice?`,
			"Is there anything with the landlord or the building we can help with?",
		],
		testimonial: [
			greeting,
			"",
			`It was a pleasure helping you find ${place}.`,
			"Would you be willing to write a few sentences about working with us? We would only share it with your permission.",
		],
		referral: [
			greeting,
			"",
			"If you know another practice owner thinking about space, we would be glad to help them the same way.",
			"A name and the best way to reach them is all we need.",
		],
		anniversary_note: [
			greeting,
			"",
			names.anniversary_years === 1
				? `It has been a year since we closed on ${place}. Congratulations!`
				: `It has been ${names.anniversary_years ?? "a few"} years since we closed on ${place}. Congratulations!`,
			"How is the space working for you? We are here whenever you need us.",
		],
	};
	return [...lines[prompt], ...signOff(names.partner)].join("\n");
}
