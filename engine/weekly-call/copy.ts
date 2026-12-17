import type {
	ClientDocument,
	ClientPhase,
	Fact,
	ScheduleKind,
	VerifiedPacket,
} from "./projection.ts";

const MONTHS = [
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December",
];
// A calendar date as words, so a sentence never splits at a period.
export function spellDate(day: string) {
	const [year, month, date] = day.split("-").map(Number);
	return `${MONTHS[(month ?? 0) - 1]} ${date}, ${year}`;
}

const PHASES: Record<ClientPhase, string> = {
	pending: "getting started",
	research: "research",
	site_selection: "site selection",
	negotiation: "negotiation",
	legal: "legal review",
	due_diligence: "due diligence",
	closing: "closing",
	closed: "closed",
};
const DOCUMENTS: Record<ClientDocument, string> = {
	loi: "letter of intent",
	counter: "counterproposal",
	lease: "lease",
	amendment: "lease amendment",
};
const SCHEDULES: Record<ScheduleKind, (on: string) => string[]> = {
	financing_deadline: (on) => [
		`The financing deadline is ${on}.`,
		`Financing needs to be in place by ${on}.`,
	],
	site_access: (on) => [
		`Site access is set for ${on}.`,
		`The site will be open to you on ${on}.`,
	],
	plan_due: (on) => [
		`Plans are due on ${on}.`,
		`The plans need to be ready by ${on}.`,
	],
	document_review: (on) => [
		`Document review is due by ${on}.`,
		`The documents need your review by ${on}.`,
	],
};

const listed = <K extends string>(
	labels: Record<K, unknown>,
	key: string,
): key is K => Object.hasOwn(labels, key);

// The approved sentences for one fact. Doc chooses among them; nothing else is a fact.
function factSentences(
	fact: Fact,
	audience: VerifiedPacket["audience"],
): string[] {
	switch (fact.kind) {
		case "tour": {
			const on = spellDate(fact.on);
			if (fact.status === "scheduled")
				return [
					`Your tour is scheduled for ${on}.`,
					`We have your tour set for ${on}.`,
				];
			if (fact.status === "completed")
				return [
					`We completed your tour on ${on}.`,
					`Your tour took place on ${on}.`,
				];
			return [
				`The tour planned for ${on} was cancelled.`,
				`We cancelled the tour that was set for ${on}.`,
			];
		}
		case "offer":
			return {
				open: ["Your offer is out and awaiting a response."],
				countered: [
					"The other side countered your offer.",
					"Your offer received a counteroffer.",
				],
				accepted: [
					"Your offer was accepted.",
					"The other side accepted your offer.",
				],
				rejected: [
					"Your offer was declined.",
					"The other side declined your offer.",
				],
				withdrawn: ["The offer was withdrawn."],
			}[fact.status];
		case "phase": {
			if (!listed(PHASES, fact.phase)) return [];
			const phase = PHASES[fact.phase];
			return [`Your deal is now in ${phase}.`, `We have moved into ${phase}.`];
		}
		case "document": {
			if (!listed(DOCUMENTS, fact.document_kind)) return [];
			const name = DOCUMENTS[fact.document_kind];
			return {
				added: [
					`The ${name} is now on file.`,
					`We added the ${name} to your file.`,
				],
				replaced: [
					`A revised ${name} is now on file.`,
					`We updated the ${name} on file.`,
				],
				withdrawn: [`The ${name} was withdrawn.`],
			}[fact.status];
		}
		case "schedule": {
			return listed(SCHEDULES, fact.date_kind)
				? SCHEDULES[fact.date_kind](spellDate(fact.on))
				: [];
		}
		case "request": {
			const due = fact.due_on && spellDate(fact.due_on);
			if (audience === "client")
				return due
					? [
							`We need your decision by ${due}.`,
							`Please let us know your decision by ${due}.`,
						]
					: [
							"We need your decision on the next step.",
							"Please let us know your decision when you can.",
						];
			return due
				? [
						`Please complete the item we requested by ${due}.`,
						`We need the requested item from you by ${due}.`,
					]
				: [
						"Please complete the item we requested.",
						"We still need the requested item from you.",
					];
		}
	}
}

export type CopyContext = {
	reader_name: string;
	sender_name: string;
	week_of: string;
};

export type CopyUnits = {
	subjects: string[];
	greetings: string[];
	transitions: string[];
	facts: { fact: Fact; sentences: string[]; required: boolean }[];
	closings: string[];
	signature: string;
};

export function copyUnits(
	packet: VerifiedPacket,
	{ reader_name, sender_name, week_of }: CopyContext,
): CopyUnits {
	const first = reader_name.trim().split(/\s+/)[0];
	return {
		subjects: [
			"Weekly update",
			"This week's update",
			`Update for the week of ${spellDate(week_of)}`,
		],
		greetings: [
			...(first ? [`Hi ${first},`, `Hello ${first},`] : []),
			"Hi,",
			"Hello,",
		],
		transitions: [
			"Here is this week's update.",
			"Here is where things stand this week.",
			"A quick update from this week.",
		],
		facts: packet.facts.map((fact) => ({
			fact,
			sentences: factSentences(fact, packet.audience),
			required: fact.kind === "request",
		})),
		closings: ["Thanks,", "Thank you,", "Best,"],
		signature: sender_name.trim(),
	};
}

export type CopyCheck =
	| { state: "current" }
	| {
			state: "blocked";
			reason:
				| "hidden_character"
				| "markup"
				| "link"
				| "subject"
				| "unsupported_sentence"
				| "ambiguous_sentence"
				| "repeated_sentence"
				| "missing_request"
				| "no_fact"
				| "shape";
			sentence?: string;
	  };

// Invisible, control, bidirectional and other format characters.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\u2028\u2029]/u;
const MARKUP = /[<>[\]{}`*_#|\\]|&[a-z]+;|&#/i;
const LINK = /https?:|www\.|mailto:|@|\.(com|net|org|io|co|us|test)\b/i;

function sentencesOf(body: string) {
	return body
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line !== "")
		.flatMap((line) => line.split(/(?<=[.!?])\s+/));
}

const blocked = (
	reason: Extract<CopyCheck, { state: "blocked" }>["reason"],
	sentence?: string,
): CopyCheck => ({
	state: "blocked",
	reason,
	...(sentence !== undefined && { sentence }),
});

// The whole subject and body must parse back into the approved units: a greeting,
// facts and transitions, then a closing and the sender's name. Anything else,
// a changed number, a flipped meaning or a pasted secret, has no unit to match.
export function checkWeeklyCopy(
	units: CopyUnits,
	{ subject, body }: { subject: string; body: string },
): CopyCheck {
	const whole = `${subject}\n${body}`;
	const normalized = whole.replaceAll("\r\n", "\n").replaceAll("\t", " ");
	if (HIDDEN.test(normalized.replaceAll("\n", "")))
		return blocked("hidden_character");
	if (MARKUP.test(whole)) return blocked("markup");
	if (LINK.test(whole)) return blocked("link");
	if (!units.subjects.includes(subject.trim()))
		return blocked("subject", subject);
	const sentences = sentencesOf(normalized.slice(normalized.indexOf("\n") + 1));
	const greeting = sentences.shift();
	const signature = sentences.pop();
	const closing = sentences.pop();
	if (
		greeting === undefined ||
		!units.greetings.includes(greeting) ||
		closing === undefined ||
		!units.closings.includes(closing) ||
		signature !== units.signature
	)
		return blocked("shape");
	const used = new Set<number>();
	const transitions = new Set<string>();
	for (const sentence of sentences) {
		if (units.transitions.includes(sentence)) {
			if (transitions.has(sentence))
				return blocked("repeated_sentence", sentence);
			transitions.add(sentence);
			continue;
		}
		const matches = units.facts.flatMap(({ sentences: options }, index) =>
			options.includes(sentence) ? [index] : [],
		);
		if (matches.length === 0) return blocked("unsupported_sentence", sentence);
		if (matches.length > 1) return blocked("ambiguous_sentence", sentence);
		const [index] = matches as [number];
		if (used.has(index)) return blocked("repeated_sentence", sentence);
		used.add(index);
	}
	if (used.size === 0) return blocked("no_fact");
	const missing = units.facts.find(
		({ required }, index) => required && !used.has(index),
	);
	if (missing) return blocked("missing_request", missing.sentences[0]);
	return { state: "current" };
}
