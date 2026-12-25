import { type RawBuilder, sql, type Transaction } from "kysely";
import type { StepPurpose } from "../shared/deals.ts";
import type { HomeDisplayDeal, HomeTaskCategory } from "../shared/home.ts";
import {
	type PartySubject,
	partyMapHref,
} from "../shared/relationships-core-wire.ts";
import { practiceContactHeld } from "./contact-holds.ts";
import { openDealExists } from "./deals/next-read.ts";
import { shortHomeTitle, stripHomeTitlePrefixes } from "./home-title.ts";
import type { DB, Json } from "./next-database.d.ts";
import {
	isOldRecordCode,
	nameOldRecords,
	type OldRecordNames,
} from "./old-record-names.ts";
import {
	confirmedLeadStep,
	earlyConfirmedLeadChange,
	earlyLeadChange,
	earlyOpportunity,
} from "./opportunities/timing.ts";
import {
	type ActivityContact,
	activitySender,
	activityWhen,
	capitalize,
	emailTopic,
} from "./plain-activity.ts";
import { partyContext } from "./relationships/party-link.ts";

const stepMetadata =
	/\b(?:[CL]-\d+|V-[A-Z0-9]+(?:-[A-Z0-9]+)*-\d+|T\s*[-−]\s*\d+\s*(?:days?|weeks?|months?|years?)|loop\s*#\s*\d+)\b/gi;
const storedDate =
	/\b(?:(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday) )?(\d{4}-\d{2}-\d{2})([T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))?\b/g;
const edgePunctuation = /^[\s:;,·–—-]+|[\s:;,·–—-]+$/g;
const markdownLink = /\[([^\]]+)\]\(((?:[^\s()]|\([^\s()]*\))+)\)/g;

export function homeDisplayText(text: string | null) {
	return (text ?? "")
		.replace(/(^|\n)[ \t]*(?:#{1,6}|[-+*]|\d+[.)]|>)[ \t]+/g, "$1")
		.replace(markdownLink, "$1")
		.replace(/(\*{1,3}|`{1,3}|~~)(?=\S)(.+?)(?<=\S)\1/g, "$2")
		.replace(/(?<!\w)(_{1,3})(?=\S)(.+?)(?<=\S)\1(?!\w)/g, "$2")
		.replace(/\([^()]*\)|\[[^[\]]*\]/g, (aside) => {
			const cleaned = aside.replace(stepMetadata, "");
			if (cleaned === aside) return aside;
			const label = cleaned
				.slice(1, -1)
				.replace(/^[\s,;:·–—-]+|[\s,;:·–—-]+$/g, "");
			return label ? `${aside[0]}${label}${aside.at(-1)}` : "";
		})
		.replace(stepMetadata, "")
		.replace(/\s+/g, " ")
		.replace(storedDate, (original, weekday, date, time) => {
			const timestamp = time
				? new Date(date + time)
				: new Date(`${date}T12:00:00Z`);
			if (!Number.isFinite(timestamp.getTime())) return original;
			return time
				? dateTimeLabel.format(timestamp)
				: `${weekday ? `${weekday}, ` : ""}${dateLabel.format(timestamp)}`;
		})
		.replace(/ +([,.;:!?])/g, "$1")
		.replace(edgePunctuation, "");
}

export function homeStepText(text: string) {
	return stripHomeTitlePrefixes(homeDisplayText(text));
}

// Reminders are steps to go and do; the Inbox holds decisions to answer.
export type HomeTile = "reminders" | "inbox";

type StepWording = {
	what: string;
	item_title: string | null;
};

export type HomeStep = StepWording & {
	context_label: string | null;
	status: string | null;
	due_on: string | null;
	hold_until: string | null;
	call_at: string | null;
	call_contact: string | null;
};

export type StepItem = {
	id: string;
	bullet: Json;
} & (
	| { completed_at: string; completed_by_user_id: string }
	| { completed_at: null; completed_by_user_id: null }
);

export function stepItemFields(step_items: StepItem[]) {
	return {
		step_items,
		item_progress: {
			completed: step_items.filter((item) => item.completed_at !== null).length,
			total: step_items.length,
		},
	};
}

type StepEvidence = {
	call_quote: string | null;
	call_summary: string | null;
	created_at: string;
	set_by: string | null;
	source_kind: "call" | "email" | "meeting" | null;
	source_evidence: string | null;
	source_at: string | null;
};

function stepInstruction(what: string) {
	const urls: string[] = [];
	let marker = "\uE000";
	while (what.includes(marker)) marker += "\uE000";
	const mask = (link: string) => `${marker}${urls.push(link) - 1}${marker}`;
	const linkStart = /https?:\/\/\S+|\[((?:\\.|[^[\]\\])*)\]\(/gi;
	let masked = "";
	let sectionStart = 0;
	for (let match = linkStart.exec(what); match; match = linkStart.exec(what)) {
		masked += what.slice(sectionStart, match.index);
		const [link, label] = match;
		if (label === undefined) {
			masked += mask(link);
		} else {
			const before = what[match.index - 1];
			if (!label || /[\\\r\n]/.test(label) || before === "\\" || before === "!")
				return what;
			const start = linkStart.lastIndex;
			let end = start;
			let depth = 1;
			while (depth > 0 && end < what.length) {
				const character = what.charAt(end);
				if (/[\s\\<>]/.test(character)) return what;
				if (character === "(") depth++;
				if (character === ")") depth--;
				end++;
			}
			if (depth !== 0 || end === start + 1) return what;
			masked += mask(`${label} (${what.slice(start, end - 1)})`);
			linkStart.lastIndex = end;
		}
		sectionStart = linkStart.lastIndex;
	}
	masked += what.slice(sectionStart);
	if (masked.includes("](")) return what;
	return homeStepText(masked.replace(/\(\s*T-\d+\s*\)/gi, " ")).replace(
		new RegExp(`${marker}(\\d+)${marker}`, "g"),
		(_, index: string) => urls[Number(index)] ?? "",
	);
}

// The old nightly cadence saved its rule templates, "<Prefix> touch — {subject} ({ref}). N-day <role> cadence."
const cadencePrefixes = ["Relationship", "Nurture", "Periodic"];
const cadenceTouch = new RegExp(
	String.raw`^(?:${cadencePrefixes.join("|")}) touch\s*[—–:-]\s*(?<subject>.+?)(?:\.\s*(?<days>\d+)-day (?<role>\p{L}[\p{L} -]*?) cadence(?:\.\s*(?<rest>.*?))?)?\.?$`,
	"u",
);
const refAside = /\s*\([^()]*\)$/;
// Some subjects are "<company>. <person> (ref)"; "Dr. Pat Example" is one name.
const personSentence =
	/^(?<company>.*\S(?<!\b(?:Dr|Mrs?|Ms|St|Ste|Mt|Ft|Jr|Sr)))\.\s+(?<person>\p{Lu}[^.]*\([^()]*\))$/u;

function cadenceCheckIn(what: string, names: OldRecordNames) {
	const {
		subject = "",
		role,
		rest,
	} = what.trim().match(cadenceTouch)?.groups ?? {};
	if (/\bcadence\b/i.test(subject)) return null;
	const { company = subject.replace(refAside, ""), person } =
		subject.match(personSentence)?.groups ?? {};
	const name = isOldRecordCode(company)
		? (names.get(company)?.text ?? "an old record")
		: stepInstruction(company);
	if (!name) return null;
	const instruction = [person && nameOldRecords(person, names), rest]
		.map((text) => text && stepInstruction(text))
		.filter(Boolean)
		.join(". ");
	return {
		title: `Check in with ${name}${role ? ` (${role})` : ""}`,
		instruction: instruction || null,
	};
}

// For reads that show the stored wording whole, where a partner can't edit it.
export function checkInWording(what: string, names: OldRecordNames) {
	const checkIn = cadenceCheckIn(what, names);
	return checkIn
		? [checkIn.title, checkIn.instruction].filter(Boolean).join(". ")
		: what;
}

export function stepCopy(
	{ what, item_title }: StepWording,
	names: OldRecordNames,
	heading?: string,
) {
	const saved = heading || item_title?.trim();
	const checkIn = cadenceCheckIn(what, names);
	if (checkIn && !saved) return checkIn;
	const instruction = checkIn
		? checkInWording(what, names)
		: stepInstruction(what);
	const title = saved || shortHomeTitle(instruction) || "Next step";
	return {
		title,
		instruction: instruction && instruction !== title ? instruction : null,
	};
}

export function homeTaskCategory(
	step: HomeStepTarget & {
		party_id: string | null;
		party_role?: string | null;
		prospect: boolean;
		vendor_warm?: boolean;
		purpose?: StepPurpose | null;
	},
): HomeTaskCategory {
	if (homeStepTarget(step) === "deal") return "Deals";
	if (!step.party_id) return step.property_id ? "Buildings" : "Task";
	if (step.party_role === "client") return "Clients";
	if (
		step.party_role === "lead" ||
		(step.party_role === undefined && step.prospect && !step.has_vendor_role)
	)
		return "Leads";
	if (step.has_vendor_role && step.purpose === "vendor_hunt")
		return "Vendor Hunt";
	if (step.has_vendor_role && step.purpose === "vendor_nurture")
		return "Vendor Nurture";
	// Warmth comes from a recorded touch or an established relationship, never a service category or the wording.
	if (step.has_vendor_role)
		return step.vendor_warm ? "Vendor Nurture" : "Vendor Hunt";
	return "Task";
}

function taskCopy(step: HomeStep, names: OldRecordNames) {
	const copy = stepCopy(step, names);
	if (step.item_title) return copy;
	const cadence = step.what.trim().match(cadenceTouch)?.groups;
	if (cadence && copy.title.startsWith("Check in with ")) {
		const reason = cadence.days
			? `The ${cadence.days}-day ${cadence.role} cadence calls for a check-in.`
			: copy.title;
		return copy.instruction && copy.instruction.length <= 60
			? { title: copy.instruction, instruction: reason }
			: { title: "Check in", instruction: homeWhy(reason, copy.instruction) };
	}
	const full = copy.instruction ?? copy.title;
	const first = full.split(
		/(?<!\b(?:Dr|Mr|Mrs|Ms|St|Ft))[.!?]\s+(?=[A-Z])/,
		1,
	)[0];
	if (!first) return copy;
	if (first.length > 60) {
		const clause = first.split(
			/\s+(?:for|with|before|about|and|by|to)\s+/i,
			1,
		)[0];
		const title =
			clause?.includes(" ") && clause.length <= 60
				? clause
				: "Review the next action";
		return { title, instruction: full };
	}
	return first === full
		? copy
		: { title: first, instruction: full.slice(first.length + 1).trim() };
}

export type HomeActivity = {
	today: string;
	contacts: readonly ActivityContact[];
};

export function homeContactLabel(
	name: string | null,
	{ contacts }: HomeActivity,
) {
	return homeDisplayText(
		activitySender({ sender: null, sender_name: name }, contacts),
	);
}

export function homeStepCopy(
	step: HomeStep,
	evidence: StepEvidence,
	names: OldRecordNames,
	activity: HomeActivity,
	heading?: string,
	category?: HomeTaskCategory,
) {
	const { title, instruction } =
		category && !heading
			? taskCopy(step, names)
			: stepCopy(step, names, heading);
	const hold =
		step.status === "open" && step.hold_until
			? `Held until ${homeDate(step.hold_until)}`
			: null;
	const withoutEnd = (text: string) => text.replace(/[.!?]+$/, "");
	const extraEvidence = (text: string) => {
		const wording = withoutEnd(text);
		return wording === withoutEnd(title) ||
			(instruction && wording === withoutEnd(instruction))
			? null
			: text;
	};
	if (step.call_at) {
		const contact = homeContactLabel(step.call_contact, activity);
		const summary =
			homeDisplayText(evidence.call_quote) ||
			homeDisplayText(evidence.call_summary);
		const call = `Call${contact ? ` with ${contact}` : ""} ${activityWhen(step.call_at, activity.today)}`;
		return {
			title,
			why: homeWhy(
				instruction,
				extraEvidence(summary),
				call,
				summary ? null : "No call details",
				hold,
			),
		};
	}
	const setter = homeDisplayText(evidence.set_by);
	const source = evidence.source_kind
		? [
				capitalize(evidence.source_kind),
				activityWhen(evidence.source_at, activity.today),
			]
				.filter(Boolean)
				.join(" ")
		: setter
			? `Set by ${setter}`
			: `Set ${homeDate(evidence.created_at)}`;
	const detail =
		evidence.source_kind === "email"
			? emailTopic(evidence.source_evidence, [])
			: evidence.source_evidence;
	return {
		title,
		why: homeWhy(
			instruction,
			extraEvidence(homeDisplayText(detail)),
			hold || source,
		),
	};
}

const dateLabel = new Intl.DateTimeFormat("en-US", {
	dateStyle: "medium",
	timeZone: "America/Chicago",
});
const dateTimeLabel = new Intl.DateTimeFormat("en-US", {
	dateStyle: "medium",
	timeStyle: "short",
	timeZone: "America/Chicago",
});

export function homeDate(date: string) {
	return dateLabel.format(
		new Date(date.length === 10 ? `${date}T12:00:00Z` : date),
	);
}

export function homeWhy(...facts: (string | null)[]) {
	return facts
		.filter((fact): fact is string => Boolean(fact))
		.map((fact) => (/[.!?]$/.test(fact) ? fact : `${fact}.`))
		.join(" ");
}

// A target who is a client and something else opens as a client. The App asks for the role when there is none.
// Uncorrelated so the asks are read once per read instead of once per step.
export const stepAskTarget = sql`(
	select jsonb_object_agg(asked.next_step_id, jsonb_build_object('party_id', asked.target_party_id, 'context', asked.context))
	from (
		select ask.next_step_id, ask.target_party_id, min(r.role) as context
		from connector_ask ask
		left join party_role r on r.party_id = ask.target_party_id and r.role in ('client', 'lead', 'vendor')
		group by ask.id
	) asked
) -> s.id::text`;

export function stepTargetFields(db: Transaction<DB>, today = homeDay) {
	return sql`
		case when s.property_id is not null then (
			select (array_agg(dp.deal_id))[1] from deal_property dp
			where dp.property_id = s.property_id and ${openDealExists(db, sql.ref("dp.deal_id"))}
			having count(*) = 1
		) end as building_deal_id,
		coalesce(d.name, p.name, property.name, property.address) as context_label,
		-- Uncorrelated sets hash once per read instead of probing once per step.
		coalesce(s.party_id in (
			select r.party_id from party_role r where r.role = 'vendor'
			union all
			select pc.person_id from party_company pc
			join party_role r on r.party_id = pc.company_id and r.role = 'vendor'
			where (pc.started_on is null or pc.started_on <= ${today})
				and (pc.ended_on is null or pc.ended_on > ${today})
		), false) as has_vendor_role,
		coalesce(s.party_id in (
			select r.party_id from party_role r
			where r.role = 'lead' and r.stage = 'opportunity'
				and not exists (select from deal_party dp where dp.party_id = r.party_id)
		), false) as prospect,
		${partyContext(sql.ref("s.party_id"))} as party_context,
		${stepAskTarget} as ask_target
	`;
}

export const homeDayAt = (now = sql`now()`) =>
	sql<string>`(${now} at time zone 'America/Chicago')::date`;
export const homeDay = homeDayAt();

// Home admits no work left over from before a deal ended, nor any on a parked deal; the Deal Page
// still lists it. A deal ends at its closing, not its later invoice, so commission follow-ups stay.
// Uncorrelated so it hashes once per read instead of probing per step.
export const stepOnHeldDeal = sql<boolean>`s.id in (
	select held.id from next_step held
	join deal_state state on state.deal_id = held.deal_id
	cross join lateral (
		select coalesce(max(e.happened_at) filter (where e.phase in ('closed', 'dead')),
			max(e.happened_at) filter (where e.phase = 'invoiced')) as at
		from unnest(state.phase_events) e
	) ended
	where held.status = 'open' and (state.parked or state.cohort <> 'open' and (
		held.due_on <= coalesce(state.closed_on, (ended.at at time zone 'America/Chicago')::date, state.invoiced_on)
		or held.created_at <= coalesce(ended.at,
			(coalesce(state.closed_on, state.invoiced_on) + 1)::timestamp at time zone 'America/Chicago', 'infinity')))
)`;

export function opportunityStepFields(
	db: Transaction<DB>,
	now: RawBuilder<unknown>,
) {
	return sql`${stepTargetFields(db, homeDayAt(now))},
		case when ${confirmedLeadStep} then jsonb_build_object(
			'research_only', ${practiceContactHeld(sql.ref("s.party_id"))},
			'early', case when s.due_on > ${homeDayAt(now)} then ${earlyConfirmedLeadChange(now)} end
		) end as lead_reminder`;
}

export const opportunityStepDate = (now: RawBuilder<unknown>) =>
	sql`(s.due_on <= ${homeDayAt(now)} or ${earlyLeadChange(now)} is not null)`;

export function leadReminderCopy(
	reminder: NonNullable<HomeStepTarget["lead_reminder"]>,
) {
	const early = reminder.early ? earlyOpportunity(reminder.early) : null;
	return {
		title: "Follow up",
		why: [
			early?.label,
			reminder.research_only ? "Do not contact · Research only" : null,
		]
			.filter(Boolean)
			.join(" · "),
		...(early && { surfaced_early: early }),
		...(reminder.research_only && { research_only: true as const }),
	};
}

export const datedPartnerSteps = (now = sql`now()`) => sql`
	from next_step s
	join app_user u on u.id = s.owner_party_id and u.is_account_partner
	left join deal d on d.id = s.deal_id
	left join party p on p.id = s.party_id
	left join property on property.id = s.property_id
	left join home_mark m on m.user_id = s.owner_party_id and m.item_id = s.id
		and m.item_kind = case when s.call_activity_id is null then 'next_step' else 'call_follow_up' end
	where s.status = 'open' and isfinite(s.due_on)
		and (s.hold_until is null or s.hold_until <= ${homeDayAt(now)})
		and m.disposition is distinct from 'dropped'
		and (m.snoozed_until is null or m.snoozed_until <= ${now})
`;

export const visibleLeadReminder = (now = sql`now()`) =>
	sql`${confirmedLeadStep} and m.waiting_reason is null and ${opportunityStepDate(now)}`;

export type HomeStepTarget = {
	deal_id: string | null;
	building_deal_id: string | null;
	property_id: string | null;
	has_vendor_role: boolean;
	display_deal?: HomeDisplayDeal | null;
	lead_reminder?: {
		research_only: boolean;
		early: Parameters<typeof earlyOpportunity>[0] | null;
	} | null;
	/** Who the step's connector is being asked about. */
	ask_target?: {
		party_id: string;
		context: PartySubject["context"] | null;
	} | null;
};

export function homeStepTarget(step: HomeStepTarget) {
	if (step.deal_id || step.building_deal_id || step.display_deal) return "deal";
	if (step.lead_reminder) return "lead";
	if (step.has_vendor_role) return "vendor";
	if (step.property_id) return "building";
	if (step.ask_target) return "ask";
	return "other";
}

export const homeStepShown = (step: HomeStepTarget) =>
	["deal", "vendor", "building", "lead", "ask"].includes(homeStepTarget(step));

export function homeStepEligible(
	step: HomeStepTarget & { due_on: string | null },
	today: string,
) {
	return homeStepShown(step) && (!step.due_on || step.due_on <= today);
}

export const lateLabel = (days: number) =>
	`${days} ${days === 1 ? "day" : "days"} late`;

export const stepItemId = (step: { id: string; call_follow_up: boolean }) =>
	`${step.call_follow_up ? "capture_post_call_action" : "next_action"}:${step.id}`;

export function dealStepUrl(dealId: string, stepId: string) {
	return `/deals?deal=${dealId}&focus=next-step&step=${stepId}`;
}

type StepTarget = Pick<
	HomeStepTarget,
	| "deal_id"
	| "building_deal_id"
	| "has_vendor_role"
	| "lead_reminder"
	| "ask_target"
> & {
	id: string;
	party_id: string | null;
	party_context: PartySubject["context"];
	prospect: boolean;
};

export function askUrl({
	party_id,
	context,
}: NonNullable<HomeStepTarget["ask_target"]>) {
	return `/relationships?node=party:${party_id}&view=intro${context ? `&context=${context}` : ""}`;
}

export function stepRecordUrl(step: StepTarget) {
	if (step.ask_target) return askUrl(step.ask_target);
	if (step.deal_id) return dealStepUrl(step.deal_id, step.id);
	if (step.party_id) {
		if (step.lead_reminder) return `/leads/${step.party_id}?step=${step.id}`;
		return step.prospect && !step.has_vendor_role
			? `/deals?prospect=${step.party_id}&focus=follow-up&step=${step.id}`
			: `${partyMapHref(step.party_id, step.party_context)}&step=${step.id}`;
	}
	return step.building_deal_id && `/deals?deal=${step.building_deal_id}`;
}

export function stepOpenUrl(step: StepTarget & { call_id: string | null }) {
	return step.call_id ? `/calls?session=${step.call_id}` : stepRecordUrl(step);
}
