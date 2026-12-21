import { sql, type Transaction } from "kysely";
import type {
	ClosingDocument,
	ClosingPacket,
	ClosingSignature,
	PlanClosingRoom,
} from "../../shared/deals.ts";
import { sourceInMailbox } from "../home-email-thread.ts";
import type { DB } from "../next-database.d.ts";

type Filed = {
	id: string;
	name: string;
	kind: string | null;
	version: number;
	supersedes_id: string | null;
};

type Subject = {
	id: string;
	name: string;
	kind: string | null;
	phase: string | null;
	cohort: string | null;
	parked: boolean | null;
	client_name: string | null;
	client_email: string | null;
	closed_value: number | string | null;
	participants: {
		role: string;
		name: string;
		email: string | null;
		phone: string | null;
	}[];
	critical_dates: {
		id: string;
		label: string;
		due_on: string | null;
		status: string;
	}[];
	next_actions: {
		status: string | null;
		display_title: string | null;
		due_on: string | null;
	}[];
	documents: Filed[];
	lease: { executed_on: string | null } | null;
	checklist: { phases: { items: { id: string; status: string }[] }[] };
	offers: { status: string | null; other_terms: string | null }[];
	thread: { text: string | null }[];
	correspondence: { kind: string; activity_id: string }[];
};

/** A filed document with its newest page-text reading, when one exists. */
export type FiledText = {
	id: string;
	status: string | null;
	coverage: string | null;
	pages: string[] | null;
};

export type PaymentEmail = {
	activity_id: string;
	happened_at: string;
	sender: string;
	subject: string;
	body: string;
};

export type ClosingFacts = { files: FiledText[]; emails: PaymentEmail[] };

const CLOSING_PHASES = new Set(["legal", "due_diligence", "closing"]);
const FILE_CAP = 12;
const EMAIL_CAP = 25;

const CLOSING_STATEMENT =
	/closing\s+statement|settlement\s+statement|closing\s+disclosure|\bhud\s?1\b|final\s+settlement/i;
const ESTOPPEL = /estoppel/i;
const PAYMENT_FILE =
	/wire|wiring|escrow|payoff|disbursement|remittance|payment\s+(?:instructions|letter|notice|form)/i;
const AGREEMENT_KINDS = new Set(["lease", "amendment", "purchase", "closing"]);
const AGREEMENT_NAME =
	/\b(?:lease|amendment|purchase|sale|psa|deed|assignment|execution)\b/i;
const NOT_AGREEMENT =
	/\b(?:loi|letter of intent|proposal|representation|invoice|counter)\b/i;
const NOT_AGREEMENT_KINDS = new Set(["loi", "counter", "invoice"]);
const FINAL_AGREEMENT = /\b(?:executed|countersigned|signed|final)\b/i;

// File names separate words with underscores, hyphens and dots as often as with spaces.
const words = (name: string) => name.replace(/[_.-]+/g, " ");
const describe = ({ name, kind }: Pick<Filed, "name" | "kind">) =>
	words(`${kind ?? ""} ${name}`);
const isClosingStatement = (file: Filed) =>
	CLOSING_STATEMENT.test(describe(file));
const isEstoppel = (file: Filed) => ESTOPPEL.test(describe(file));
const isPaymentFile = (file: Filed) => PAYMENT_FILE.test(describe(file));
const isAgreement = (file: Filed) =>
	!NOT_AGREEMENT_KINDS.has(file.kind ?? "") &&
	!NOT_AGREEMENT.test(words(file.name)) &&
	(AGREEMENT_KINDS.has(file.kind ?? "") ||
		AGREEMENT_NAME.test(words(file.name)));
const closingFile = (file: Filed) =>
	isClosingStatement(file) || isEstoppel(file) || isPaymentFile(file);
const finalAgreement = (file: Filed) =>
	isAgreement(file) && FINAL_AGREEMENT.test(words(file.name));

/** The newest version of each filed document, newest first. */
function currentFiles(documents: Filed[]) {
	const replaced = new Set(documents.map(({ supersedes_id }) => supersedes_id));
	return documents.filter(({ id }) => !replaced.has(id));
}

export function closingRoomApplies(subject: Subject) {
	return (
		subject.cohort === "open" &&
		!subject.parked &&
		(CLOSING_PHASES.has(subject.phase ?? "") ||
			currentFiles(subject.documents).some(
				(file) => closingFile(file) || finalAgreement(file),
			))
	);
}

type ClosingFiles = {
	statement: Filed | undefined;
	estoppels: Filed[];
	agreements: Filed[];
	payments: Filed[];
	/** Read first: the statement and payment files, then estoppels, then agreements, newest first. */
	read: Filed[];
	unchecked: Filed[];
};

function closingFiles({ documents }: Subject): ClosingFiles {
	const current = currentFiles(documents);
	const statement = current.find(isClosingStatement);
	const others = current.filter((file) => !isClosingStatement(file));
	const payments = others.filter(isPaymentFile);
	const estoppels = others.filter(isEstoppel);
	const agreements = others.filter(
		(file) => isAgreement(file) && !closingFile(file),
	);
	const ranked = [
		...new Set([
			...(statement ? [statement] : []),
			...payments,
			...estoppels,
			...agreements,
		]),
	];
	return {
		statement,
		estoppels,
		agreements,
		payments,
		read: ranked.slice(0, FILE_CAP),
		unchecked: ranked.slice(FILE_CAP),
	};
}

// E-signature services stamp their own marks beside each signature; a wet signature leaves none.
// An envelope ID is stamped before anyone signs, so it proves nothing.
const SIGNED_MARK =
	/\/s\/\s*[a-z]|\b(?:electronically|digitally|e-?)\s*signed by:?\s+(?!(?:both|all|each|either|every|any|the)\b)[a-z]|signed by:\s*(?!(?:both|all|each|either|every|any|the)\b)[a-z]|dotloop verified/gi;
const INSTRUCTION =
	/\b(?:must|shall|will|should|to|may|needs?\s+to|be)\s+(?:be\s+)?$/i;
const BLANK_SIGNATURE =
	/\b(?:signature|signed|by|buyer|seller|purchaser|borrower|tenant|landlord|lessee|lessor)\s*:?\s*_{4,}|_{6,}\s*\n\s*(?:signature|buyer|seller|purchaser|borrower|tenant|landlord)\b/i;
// A signer label with nothing after it, followed by a blank line, another label or the end.
const EMPTY_SIGNATURE =
	/^[ \t]*(?:signature|buyer|seller|purchaser|borrower|tenant|landlord|lessee|lessor)[ \t]*:[ \t]*(?:\n[ \t]*(?:$|[a-z][a-z ]{0,20}:)|$(?![\s\S]))/im;
const PENDING_SIGNATURE =
	/\b(?:signature|signed|by|buyer|seller|purchaser|borrower|tenant|landlord|lessee|lessor)\s*:?\s*\[?\s*(?:pending|awaiting|not (?:yet )?signed|unsigned)\b/i;

const signedMark = (text: string) =>
	[...text.matchAll(SIGNED_MARK)].some(
		({ index }) =>
			!INSTRUCTION.test(text.slice(Math.max(0, index - 24), index)),
	);

const unreadableReason = (file: FiledText | undefined) =>
	!file || file.status === null
		? "no page text has been read yet"
		: file.status !== "produced" ||
				file.coverage === "no_text" ||
				file.coverage === "unavailable"
			? "no page has readable text"
			: null;

const UNCHECKED = "not read here; open it and check it by hand";

// Page text keeps CRLF or bare CR line ends; the line-based patterns read LF only.
const pageText = (pages: string[] | null | undefined) =>
	(pages ?? []).join("\n").replace(/\r\n?/g, "\n");

export function signatureOf(file: FiledText | undefined): {
	signature: ClosingSignature;
	reason: string;
} {
	const unreadable = unreadableReason(file);
	if (unreadable || !file)
		return { signature: "unreadable", reason: unreadable ?? "" };
	const text = pageText(file.pages);
	if (BLANK_SIGNATURE.test(text))
		return { signature: "unsigned", reason: "a signature line is blank" };
	if (file.coverage === "partial")
		return {
			signature: "unreadable",
			reason: "some pages have no readable text",
		};
	if (PENDING_SIGNATURE.test(text))
		return { signature: "unverified", reason: "a signature is still pending" };
	if (EMPTY_SIGNATURE.test(text))
		return { signature: "unverified", reason: "a signature line is empty" };
	return signedMark(text)
		? { signature: "signed", reason: "the page text carries a signature mark" }
		: {
				signature: "unverified",
				reason: "no signature mark was found in the page text",
			};
}

function closingDocument(
	file: Filed,
	text: FiledText | undefined,
	checked: boolean,
): ClosingDocument {
	return {
		id: file.id,
		name: file.name,
		kind: file.kind,
		version: file.version,
		...(checked
			? signatureOf(text)
			: { signature: "unreadable", reason: UNCHECKED }),
	};
}

const statementMessages = {
	missing: "No closing statement filed yet.",
	signed: "Signed closing statement filed.",
	unsigned: "Unsigned closing statement — cannot mark deal won",
	unreadable: "Unreadable closing statement — verify signatures before closing",
	unverified:
		"Closing statement signatures not found — verify before marking the deal won",
} as const;

// PostgreSQL's ~* prefilter and the page-text reader share this pattern, so both see the same mentions.
const PAYMENT_TERMS =
	"(^|[^a-z])(wire|wiring|routing|aba|ach|swift|bank account|beneficiary bank|escrow account|remit|remittance|payment instructions|(account|acct) *(number|no|#|:))([^a-z]|$)";
const PAYMENT_WORDS = new RegExp(PAYMENT_TERMS, "i");
const CHANGED_PAYMENT =
	/\b(?:updated|new|revised|changed|amended|corrected|different|replacement)\s+(?:wire|wiring|routing|bank(?:ing)?|account|payment|remittance)\b|\b(?:disregard|ignore)\s+(?:the\s+|our\s+|my\s+)?(?:previous|prior|earlier|old)\b|\b(?:bank|account|routing|wire|wiring|payment|remittance)(?:\s+(?:details|information|info|instructions))?\s+(?:(?:has|have|was|were)\s+(?:been\s+)?)?(?:changed|updated|revised)\b/i;
// A number ends at the next non-digit, never a word boundary: file names run letters and underscores straight on.
const ROUTING =
	/\b(?:routing|aba|rtn)\b[^0-9\n]{0,30}(\d(?:[ -]{0,3}\d){8})(?!\d)/gi;
const ACCOUNT =
	/\b(?:account|acct)(?:\s*(?:number|no\.?|#)|\b)\s*[:#]?\s*(\d(?:[ -]{0,3}\d){3,19})(?!\d)/gi;
const LONG_NUMBER = /(?<!\d)\d(?:[ -]{0,3}\d){7,}(?!\d)/g;
const DATE = /^(?:\d{4}[- ]\d{1,2}[- ]\d{1,2}|\d{1,2}[- ]\d{1,2}[- ]\d{4})$/;

const digits = (text: string, pattern: RegExp) =>
	new Set(
		[...text.matchAll(pattern)].map((hit) => (hit[1] ?? "").replace(/\D/g, "")),
	);
const ending = (number: string) =>
	`ending ${number.replace(/\D/g, "").slice(-4)}`;

/** Shows only the last four digits of any account, routing or other long number. */
function redactPayment(text: string) {
	const masked = [ROUTING, ACCOUNT].reduce(
		(current, pattern) =>
			current.replace(pattern, (hit, number: string) =>
				hit.replace(number, ending(number)),
			),
		text,
	);
	return masked.replace(LONG_NUMBER, (number) =>
		DATE.test(number) ? number : ending(number),
	);
}

type PaymentSource = { label: string; text: string };

function paymentCheck(sources: PaymentSource[]) {
	const read = sources
		.filter(({ text }) => PAYMENT_WORDS.test(text))
		.map((source) => ({
			...source,
			changed: CHANGED_PAYMENT.test(source.text),
			routing: digits(source.text, ROUTING),
			account: digits(source.text, ACCOUNT),
		}));
	const changed = read
		.filter(({ changed }) => changed)
		.map(({ label }) => ({
			kind: "changed" as const,
			summary: `Changed payment instructions in ${label}. Call the sender at a number already on file before any money moves.`,
			sources: [label],
		}));
	const conflicts = (["routing", "account"] as const).flatMap((field) => {
		const numbers = new Set(read.flatMap((source) => [...source[field]]));
		if (numbers.size < 2) return [];
		return [
			{
				kind: "conflicting" as const,
				summary: `Different ${field} numbers (${[...numbers].map(ending).join(", ")}) appear across these sources. Verify by phone at a number already on file; treat none as approved.`,
				sources: read
					.filter((source) => source[field].size)
					.map(({ label }) => label),
			},
		];
	});
	return { alerts: [...changed, ...conflicts], mentions: read.length };
}

const signatureLabels = {
	signed: "Signed",
	unsigned: "Not signed",
	unreadable: "Unreadable; verify signatures",
	unverified: "Signatures not confirmed",
} as const;

const kindLabel = (kind: string | null) =>
	kind
		? kind.charAt(0).toUpperCase() + kind.slice(1).replaceAll("_", " ")
		: "Document";

const documentLine = (file: ClosingDocument) =>
	`${file.name} · ${kindLabel(file.kind)} · version ${file.version} · ${signatureLabels[file.signature]}`;

type Item = PlanClosingRoom["readiness"][number];
type Party = Subject["participants"][number];

function contact(role: string, subject: Subject) {
	return subject.participants.filter((party) => party.role === role);
}

const contactLine = ({ name, email, phone }: Party) =>
	[name, email, phone].filter(Boolean).join(" · ");

const LEASE_BACK = /lease[\s-]?back/i;

const readinessLabels = {
	entity: "Final entity",
	attorney: "Attorney",
	title: "Title contact",
	conditions: "Outstanding conditions",
	signatures: "Required signatures",
	estoppel: "Estoppel",
	critical_dates: "Critical dates",
	final_agreements: "Final agreements",
	executed_comparable: "Executed comparable",
	cpa_lease_back: "CPA and lease-back",
} satisfies Record<Item["key"], string>;

const item = (
	key: Item["key"],
	state: Item["state"],
	detail: string,
): Item => ({
	key,
	label: readinessLabels[key],
	state,
	detail,
});

const allSigned = (files: ClosingDocument[]) =>
	files.every(({ signature }) => signature === "signed");
const signatureList = (files: ClosingDocument[]) =>
	files
		.map((file) => `${file.name}: ${signatureLabels[file.signature]}`)
		.join("; ");
const contacts = (parties: Party[]) => parties.map(contactLine).join("; ");

const SIGNING_ROLE = "(?:buyer|purchaser|tenant|lessee|borrower|assignee)";
const NOTICE_CLAUSE = /\b(?:notices?|cop(?:y|ies))\s+to\b[^\n]*/gi;

/** Whether the agreement text names the client as the buying or leasing party, not only for notices. */
function namesClientAsSigner(text: string, client: string) {
	const name = RegExp.escape(client);
	return new RegExp(
		`\\b${SIGNING_ROLE}\\s*:\\s*${name}|${name}[^\\n]{0,40}?\\(\\s*(?:the\\s+)?["“]?${SIGNING_ROLE}\\b|${name},?\\s+as\\s+(?:the\\s+)?${SIGNING_ROLE}\\b`,
		"i",
	).test(text.replace(NOTICE_CLAUSE, ""));
}

function entityItem(client: string | null, agreementText: string): Item {
	if (!client) return item("entity", "missing", "No client entity on file.");
	return namesClientAsSigner(agreementText, client)
		? item(
				"entity",
				"ready",
				`${client} appears in the final agreement text as the signing party.`,
			)
		: item(
				"entity",
				"verify",
				`${client} is the client on file. Confirm it matches the signing entity in the final agreements.`,
			);
}

const partyItem = (
	key: "attorney" | "title",
	parties: Party[],
	absent: Item,
): Item => (parties.length ? item(key, "ready", contacts(parties)) : absent);

function titleAbsent(kind: string | null): Item {
	return kind === "lease"
		? item(
				"title",
				"not_applicable",
				"No title contact on file. Add one if this lease closes through title.",
			)
		: item("title", "missing", "No title contact on file.");
}

const conditionsItem = (conditions: string[]): Item =>
	conditions.length
		? item(
				"conditions",
				"verify",
				`${conditions.length} open ${conditions.length === 1 ? "step" : "steps"}.`,
			)
		: item("conditions", "ready", "No open steps.");

function signaturesItem(signed: ClosingDocument[]): Item {
	if (!signed.length)
		return item(
			"signatures",
			"missing",
			"No final agreement or closing statement filed.",
		);
	const state = signed.some(({ signature }) => signature === "unsigned")
		? "missing"
		: allSigned(signed)
			? "ready"
			: "verify";
	return item("signatures", state, signatureList(signed));
}

function estoppelItem(kind: string | null, estoppels: ClosingDocument[]): Item {
	if (kind === "land")
		return item("estoppel", "not_applicable", "Not used for a land deal.");
	return estoppels.length
		? item(
				"estoppel",
				allSigned(estoppels) ? "ready" : "verify",
				signatureList(estoppels),
			)
		: item(
				"estoppel",
				"verify",
				"No estoppel filed. Confirm whether one is required.",
			);
}

function datesItem(dates: PlanClosingRoom["dates"]): Item {
	const proposed = dates.filter(({ status }) => status === "proposed").length;
	return dates.length
		? item(
				"critical_dates",
				proposed ? "verify" : "ready",
				`${dates.length} open, ${proposed} still proposed.`,
			)
		: item("critical_dates", "missing", "No open critical dates recorded.");
}

const agreementsItem = (agreements: ClosingDocument[]): Item =>
	agreements.length
		? item(
				"final_agreements",
				allSigned(agreements) ? "ready" : "verify",
				agreements
					.map(({ name, version }) => `${name} version ${version}`)
					.join("; "),
			)
		: item("final_agreements", "missing", "No final agreement filed.");

const recordedTerms = ({ kind, lease, closed_value }: Subject) =>
	kind === "lease"
		? lease?.executed_on &&
			`Executed lease recorded, signed ${lease.executed_on}.`
		: closed_value !== null && "Final sale value recorded.";

const stepStatus = ({ checklist }: Subject, id: string) =>
	checklist.phases.flatMap(({ items }) => items).find((step) => step.id === id)
		?.status;

// Recorded terms are only a hint; the executed comp is a step a partner checks by hand.
function executedItem(subject: Subject): Item {
	const recorded = recordedTerms(subject) || "";
	const status = stepStatus(subject, "executed_comp");
	if (status === "complete")
		return item(
			"executed_comparable",
			"ready",
			`${recorded} A partner checked the executed comp.`.trim(),
		);
	if (recorded)
		return item(
			"executed_comparable",
			"verify",
			`${recorded} A partner has not checked the executed comp yet.`,
		);
	return item(
		"executed_comparable",
		"missing",
		subject.kind === "lease"
			? "No executed lease terms recorded."
			: "No final sale terms recorded.",
	);
}

function cpaItem(cpas: Party[], purchase: boolean, leaseBack: boolean): Item {
	if (!purchase && !leaseBack)
		return item(
			"cpa_lease_back",
			"not_applicable",
			"No purchase or lease-back on this deal.",
		);
	return item(
		"cpa_lease_back",
		"verify",
		[
			cpas.length ? `CPA on file: ${contacts(cpas)}.` : "No CPA on file.",
			leaseBack ? "A lease-back is part of this deal." : "",
		]
			.filter(Boolean)
			.join(" "),
	);
}

type Found = {
	attorneys: Party[];
	titles: Party[];
	cpas: Party[];
	conditions: string[];
	signed: ClosingDocument[];
	estoppels: ClosingDocument[];
	agreements: ClosingDocument[];
	agreementText: string;
	dates: PlanClosingRoom["dates"];
	purchase: boolean;
	leaseBack: boolean;
};

function readinessOf(subject: Subject, found: Found): Item[] {
	return [
		entityItem(subject.client_name, found.agreementText),
		partyItem(
			"attorney",
			found.attorneys,
			item("attorney", "missing", "No attorney on file."),
		),
		partyItem("title", found.titles, titleAbsent(subject.kind)),
		conditionsItem(found.conditions),
		signaturesItem(found.signed),
		estoppelItem(subject.kind, found.estoppels),
		datesItem(found.dates),
		agreementsItem(found.agreements),
		executedItem(subject),
		cpaItem(found.cpas, found.purchase, found.leaseBack),
	];
}

const conditionsOf = ({ next_actions }: Subject) =>
	next_actions
		.filter(({ status }) => status === "open")
		.map(({ display_title, due_on }) =>
			[display_title ?? "Untitled step", due_on && `due ${due_on}`]
				.filter(Boolean)
				.join(" · "),
		);

const datesOf = ({ critical_dates }: Subject): PlanClosingRoom["dates"] =>
	critical_dates.flatMap(({ id, label, due_on, status }) =>
		due_on && (status === "open" || status === "proposed")
			? [
					{
						id,
						label,
						on: due_on,
						status: status === "open" ? "confirmed" : "proposed",
					},
				]
			: [],
	);

const hasLeaseBack = (subject: Subject) =>
	subject.kind === "sale_leaseback" ||
	[
		...subject.thread.map(({ text }) => text),
		...subject.offers.map(({ other_terms }) => other_terms),
		...subject.next_actions.map(({ display_title }) => display_title),
		...subject.documents.map(({ name }) => name),
	].some((text) => text !== null && LEASE_BACK.test(text));

function questionsOf(
	subject: Subject,
	found: Found,
	statement: ClosingDocument | undefined,
) {
	const client = subject.client_name;
	return [
		client &&
			!namesClientAsSigner(found.agreementText, client) &&
			`Is ${client} the exact entity signing at closing?`,
		found.purchase &&
			!found.cpas.length &&
			"Has the client's CPA reviewed the purchase structure and the buying entity?",
		found.leaseBack &&
			"Do the final agreements state the lease-back rent, term and start date?",
		subject.kind !== "land" &&
			!found.estoppels.length &&
			"Is an estoppel certificate required before closing, and who is collecting it?",
		statement &&
			statement.signature !== "signed" &&
			"When will the signed closing statement be filed?",
	].filter((question): question is string => Boolean(question));
}

function unreadableOf(files: ClosingFiles, texts: Map<string, FiledText>) {
	const unread = [
		...(files.statement ? [files.statement] : []),
		...files.payments,
	].flatMap((file) => {
		const text = texts.get(file.id);
		const reason =
			unreadableReason(text) ??
			(text?.coverage === "partial"
				? "some pages have no readable text"
				: null);
		return reason && !files.unchecked.includes(file)
			? [{ id: file.id, name: file.name, reason }]
			: [];
	});
	return [
		...unread,
		...files.unchecked.map(({ id, name }) => ({ id, name, reason: UNCHECKED })),
	];
}

function paymentSources(
	facts: ClosingFacts,
	files: ClosingFiles,
): PaymentSource[] {
	const named = new Map(files.read.map((file) => [file.id, file.name]));
	return [
		...facts.emails.map((email) => ({
			label: redactPayment(
				`the email "${email.subject}" from ${email.sender} on ${email.happened_at.slice(0, 10)}`,
			),
			text: `${email.subject}\n${email.body}`,
		})),
		...facts.files.flatMap(({ id, pages }) =>
			pages?.length
				? [
						{
							label: named.get(id) ?? "a filed document",
							text: pages.join("\n"),
						},
					]
				: [],
		),
	];
}

// Names and step titles are shown and mailed, so full payment numbers in them are masked first.
const redacted = (subject: Subject): Subject => ({
	...subject,
	documents: subject.documents.map((file) => ({
		...file,
		name: redactPayment(file.name),
	})),
	next_actions: subject.next_actions.map((step) => ({
		...step,
		display_title: step.display_title && redactPayment(step.display_title),
	})),
});

/** Builds the closing room from what the deal page already read plus filed page text and payment emails. */
export function closingRoomOf(
	raw: Subject,
	facts: ClosingFacts,
): PlanClosingRoom {
	const subject = redacted(raw);
	const texts = new Map(facts.files.map((file) => [file.id, file]));
	const files = closingFiles(subject);
	const checked = new Set(files.read);
	const document = (file: Filed) =>
		closingDocument(file, texts.get(file.id), checked.has(file));
	const statement = files.statement && document(files.statement);
	const agreements = files.agreements.map(document);
	const estoppels = files.estoppels.map(document);
	const found: Found = {
		attorneys: contact("attorney", subject),
		titles: contact("title", subject),
		cpas: [...contact("cpa", subject), ...contact("accountant", subject)],
		conditions: conditionsOf(subject),
		signed: [...agreements, ...estoppels, ...(statement ? [statement] : [])],
		estoppels,
		agreements,
		agreementText: agreements
			.map(({ id }) => pageText(texts.get(id)?.pages))
			.join("\n"),
		dates: datesOf(subject),
		purchase:
			subject.kind !== null &&
			subject.kind !== "lease" &&
			subject.kind !== "land",
		leaseBack: hasLeaseBack(subject),
	};
	const questions = questionsOf(subject, found, statement);
	const readiness = readinessOf(subject, found);
	const state = statement?.signature ?? "missing";
	return {
		readiness,
		closing_statement: {
			state,
			document: statement ?? null,
			blocks_won: statement !== undefined && statement.signature !== "signed",
			message: statementMessages[state],
		},
		final_agreements: agreements,
		dates: found.dates,
		conditions: found.conditions,
		questions,
		payment: {
			...paymentCheck(paymentSources(facts, files)),
			unreadable: unreadableOf(files, texts),
		},
		packets: packetsOf(subject, {
			readiness,
			statement: statementMessages[state],
			dates: found.dates,
			conditions: found.conditions,
			questions,
			attorneys: found.attorneys,
			titles: found.titles,
			documents: found.signed,
		}),
	};
}

function packetsOf(
	subject: Subject,
	room: {
		readiness: Item[];
		statement: string;
		dates: PlanClosingRoom["dates"];
		conditions: string[];
		questions: string[];
		attorneys: Party[];
		titles: Party[];
		documents: ClosingDocument[];
	},
): PlanClosingRoom["packets"] {
	const recipients = [...room.attorneys, ...room.titles];
	const clientEmails = subject.client_email ? [subject.client_email] : [];
	const list = (lines: string[], empty: string) =>
		lines.length ? lines.map((line) => `- ${line}`) : [`- ${empty}`];
	const closing: ClosingPacket = {
		to:
			[
				...recipients.map(({ name }) => name),
				...(subject.client_name ? [subject.client_name] : []),
			].join(", ") || "Closing team",
		emails: [
			...new Set([
				...recipients.flatMap(({ email }) => (email ? [email] : [])),
				...clientEmails,
			]),
		],
		subject: `${subject.name}: closing coordination`,
		body: [
			"Hello,",
			"",
			`Here is where closing stands for ${subject.name}.`,
			"",
			"Readiness:",
			...room.readiness
				.filter(({ state }) => state !== "not_applicable")
				.map(({ label, detail }) => `- ${label}: ${detail}`),
			`- Closing statement: ${room.statement}`,
			"",
			"Dates:",
			...list(
				room.dates.map(
					({ label, on, status }) => `${label} · ${on} · ${status}`,
				),
				"None recorded",
			),
			"",
			"Open items:",
			...list(room.conditions, "None recorded"),
			...(room.questions.length
				? [
						"",
						"Questions:",
						...room.questions.map(
							(question, index) => `${index + 1}. ${question}`,
						),
					]
				: []),
			"",
			"Payment instructions: we confirm any wire or payment instruction by phone at a number already on file before money moves. Please do not rely on emailed changes.",
			"",
			"Thank you.",
		].join("\n"),
	};
	const documents: ClosingPacket = {
		to: subject.client_name ?? "Client",
		emails: clientEmails,
		subject: `${subject.name}: final documents`,
		body: [
			"Hello,",
			"",
			`These are the final documents on file for ${subject.name}:`,
			...list(room.documents.map(documentLine), "No final documents filed yet"),
			"",
			"Copies are attached by hand. Nothing has been posted to the client portal.",
			"",
			"Thank you.",
		].join("\n"),
	};
	return { closing, documents };
}

// The deal page already read the deal, its parties, dates, steps and filed documents; this reads only the page text and payment emails.
export async function readClosingRoom(
	db: Transaction<DB>,
	userId: string,
	subject: Subject,
): Promise<PlanClosingRoom | undefined> {
	if (!closingRoomApplies(subject)) return;
	const fileIds = closingFiles(subject).read.map(({ id }) => id);
	const emailIds = subject.correspondence.flatMap(({ kind, activity_id }) =>
		kind === "email" ? [activity_id] : [],
	);
	const {
		rows: [facts],
	} = await sql<ClosingFacts>`
		select
			(select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'status', e.status,
				'coverage', p.coverage, 'pages', e.pages)), '[]')
				from document f
				left join lease_projection p on p.document_id = f.id and p.deal_id = f.deal_id
				left join document_extraction e on e.id = p.extraction_id
				where f.deal_id = ${subject.id} and f.id = any(${fileIds}::uuid[])) as files,
			(select coalesce(jsonb_agg(m order by m.happened_at desc, m.activity_id), '[]') from (
				select e.activity_id, a.happened_at::text as happened_at, e.sender, e.subject, left(e.body, 20000) as body
				from email e join activity a on a.id = e.activity_id
				where e.activity_id = any(${emailIds}::uuid[])
					and (e.subject || ' ' || e.body) ~* ${PAYMENT_TERMS}
					and ${sourceInMailbox(sql`e.activity_id`, userId, { requireMailbox: true })}
				order by a.happened_at desc, a.id desc
				limit ${EMAIL_CAP}
			) m) as emails
	`.execute(db);
	return closingRoomOf(subject, facts ?? { files: [], emails: [] });
}
