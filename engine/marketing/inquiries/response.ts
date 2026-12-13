import { z } from "zod";

export const responseInput = z
	.strictObject({
		idempotency_key: z.uuid(),
		revision: z.number().int().nonnegative(),
		action: z.enum([
			"claim",
			"zone",
			"call",
			"email",
			"text",
			"reached",
			"replied",
			"opt_out",
			"prepared",
			"reviewed",
			"delivered",
		]),
		detail: z.string().trim().min(1).max(300).optional(),
	})
	.refine(({ action, detail }) => {
		if (action === "zone")
			return detail === "America/New_York" || detail === "America/Chicago";
		return (
			(action === "prepared" || action === "delivered") === Boolean(detail)
		);
	});

type Action = z.infer<typeof responseInput>["action"];

const offers: Record<string, [string, string]> = {
	lease_timeline_audit: [
		"the signed lease, all amendments, notice terms and delivery facts",
		"Map renewal and notice dates to their clauses. Verify all amendments before quoting a date.",
	],
	lease_math_review: [
		"area, term, billing basis, escalations and expenses",
		"Compare rent, expenses and pass-throughs line by line against the lease and invoices.",
	],
	own_vs_lease_model: [
		"renewal economics, ownership costs, financing, time horizon and improvements",
		"Compare cash flows over the same period and label the assumptions.",
	],
	site_benchmark: [
		"location, area, use, rent and dated alternatives",
		"Compare sites and corridor changes. Include source dates and confidence.",
	],
	fl_rent_tax: [
		"billing period, rent and common area maintenance invoices",
		"Flag invoice lines for professional review. Leave tax conclusions to the advisor.",
	],
	lease_checklist: [
		"the requested checklist version",
		"Verify the checklist version and the download on the thank-you page. Record actual delivery separately.",
	],
};

const days = [0, 1, 3, 7, 14];
const day = 86_400_000;

function calendar(timeZone: string | null) {
	const formatter = new Intl.DateTimeFormat("sv-SE", {
		timeZone: timeZone ?? "UTC",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		hourCycle: "h23",
	});
	return (date: Date) => {
		const parts = formatter.formatToParts(date);
		const part = (type: string) =>
			Number(parts.find((p) => p.type === type)?.value);
		return {
			date: Date.UTC(part("year"), part("month") - 1, part("day")),
			hour: part("hour"),
		};
	};
}

type Contact = {
	received: string;
	attempted: string | null;
	replied: boolean;
	zone: string | null;
	phone: boolean;
	email: boolean;
	text: boolean;
	timing: string | null;
};

function afterSequence(timing: string | null) {
	if (!timing || timing === "not_sure")
		return "Close follow-up unless the prospect gives a date.";
	return timing === "within_12_months"
		? "Agree on a date within 90 days. For 3–12 months, ask permission to check in monthly."
		: "Ask permission to check in quarterly.";
}

// Measure calendar days in the verified zone. UTC is only a date basis for
// email reminders while the zone is unknown, never a calling permission.
export function nextContact(
	input: Contact,
	now: Date,
): { next: string; actions: Action[] } {
	if (input.replied)
		return { next: "Contact made. Stop reminders.", actions: [] };
	const local = calendar(input.zone);
	const today = local(now);
	const start = local(new Date(input.received)).date;
	const date = (ms: number) => new Date(ms).toISOString().slice(0, 10);
	const last = input.attempted
		? (local(new Date(input.attempted)).date - start) / day
		: -1;
	const upcoming = days.find((offset) => offset > last);
	if (upcoming === undefined)
		return { next: afterSequence(input.timing), actions: [] };
	const due = days.findLast(
		(offset) => start + offset * day <= today.date && offset > last,
	);
	if (due === undefined)
		return {
			next: `Next follow-up on ${date(start + upcoming * day)}.`,
			actions: [],
		};
	const actions: Action[] = [];
	const inWindow =
		input.phone && input.zone && today.hour >= 8 && today.hour < 20;
	if (inWindow) actions.push("call");
	if (input.email) actions.push("email");
	if (inWindow && input.text) actions.push("text");
	let next = inWindow
		? "Call manually."
		: input.email
			? "Prepare an email now."
			: "No email was provided.";
	if (input.phone && !input.zone)
		next += " Verify the prospect’s time zone before calling.";
	else if (input.phone && !inWindow)
		next += ` Next callback on ${date(today.date + (today.hour >= 20 ? day : 0))} at 8 a.m. local time.`;
	return { next: `Day ${due} · ${next}`, actions };
}

type RecordedAction = {
	action: Action;
	recorded_at: string;
	detail: string | null;
};
export type InquiryFacts = {
	received_at: string;
	offer: { slug: string; label: string };
	phone: string | null;
	email: string | null;
	heard_about: string | null;
	timing: string | null;
	sms_opt_in: boolean;
	policy: {
		held: boolean;
		review: boolean;
		mine: boolean;
		owner: string | null;
		replied: boolean;
		events: RecordedAction[];
	};
};

function restriction(
	policy: InquiryFacts["policy"],
	knownOffer: boolean,
	logged: ReadonlySet<Action>,
) {
	if (policy.held || logged.has("opt_out")) return "Do not contact.";
	if (policy.review || !knownOffer)
		return "Review the identity, offer and owner before responding.";
	if (!policy.mine && policy.owner) return "Assigned to another partner.";
	return null;
}

function responseActions(
	logged: ReadonlySet<Action>,
	contact: ReturnType<typeof nextContact>,
	replied: boolean,
	phone: string | null,
): Action[] {
	if (!logged.size) return ["claim"];
	if (logged.has("delivered")) return [];
	const actions: Action[] = [];
	if (!replied) {
		if (phone) actions.push("zone");
		actions.push(...contact.actions, "reached", "replied");
	}
	actions.push("opt_out");
	if (!logged.has("prepared")) actions.push("prepared");
	else if (!logged.has("reviewed")) actions.push("reviewed");
	else actions.push("delivered");
	return actions;
}

function fulfillmentStage(logged: ReadonlySet<Action>) {
	if (logged.has("delivered")) return "Delivered";
	if (logged.has("reviewed")) return "Reviewed";
	if (logged.has("prepared")) return "Prepared";
	return "Requested";
}

export function responsePlan({ policy, ...row }: InquiryFacts, now: Date) {
	const { events, review, owner, mine } = policy;
	const offer = Object.hasOwn(offers, row.offer.slug)
		? offers[row.offer.slug]
		: undefined;
	const attempts = events.filter((e) =>
		["call", "email", "text", "reached"].includes(e.action),
	);
	const zone = events.findLast((e) => e.action === "zone")?.detail ?? null;
	const logged = new Set(events.map((event) => event.action));
	const replied =
		policy.replied || logged.has("reached") || logged.has("replied");
	const reason = restriction(policy, !!offer, logged);
	const contact = nextContact(
		{
			received: row.received_at,
			attempted: attempts.at(-1)?.recorded_at ?? null,
			replied,
			zone,
			phone: !!row.phone,
			email: !!row.email,
			text: row.sms_opt_in,
			timing: row.timing,
		},
		now,
	);
	const actions = reason
		? []
		: responseActions(logged, contact, replied, row.phone);
	const target = Date.parse(row.received_at) + 300000;
	const first = attempts[0]?.recorded_at ?? null;
	return {
		revision: events.length,
		owner,
		actions,
		next: reason ?? contact.next,
		zone,
		target_at: new Date(target).toISOString(),
		first_attempt_at: first,
		late: (first ? Date.parse(first) : now.getTime()) > target,
		deliverable: offer?.[1] ?? "Verify the requested review.",
		draft:
			offer && actions.includes("email")
				? `Thank you for requesting the ${row.offer.label}. To get started, could you confirm ${offer[0]}? Let’s arrange a secure way to share any documents.${row.heard_about ? "" : " How did you hear about us?"}`
				: null,
		evidence:
			mine && !review
				? (events.find((e) => e.action === "prepared")?.detail ?? null)
				: null,
		stage: fulfillmentStage(logged),
	};
}
