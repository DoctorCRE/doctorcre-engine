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
	/closing[\s_-]+statement|settlement[\s_-]+statement|closing[\s_-]+disclosure|\bhud[\s_-]?1\b|\balta\b|final[\s_-]+settlement/i;
const ESTOPPEL = /estoppel/i;
const PAYMENT_FILE =
	/wire|wiring|escrow|payoff|disbursement|remittance|payment[\s_-]+instructions/i;
const AGREEMENT_KINDS = new Set(["lease", "amendment", "purchase", "closing"]);
const AGREEMENT_NAME =
	/\b(?:lease|amendment|purchase|sale|psa|deed|assignment|execution)\b/i;
const NOT_AGREEMENT =
	/\b(?:loi|letter of intent|proposal|representation|invoice|counter)\b/i;
const NOT_AGREEMENT_KINDS = new Set(["loi", "counter", "invoice"]);

const describe = ({ name, kind }: Pick<Filed, "name" | "kind">) =>
	`${kind ?? ""} ${name}`;
const isClosingStatement = (file: Filed) =>
	CLOSING_STATEMENT.test(describe(file));
const isEstoppel = (file: Filed) => ESTOPPEL.test(describe(file));
const isPaymentFile = (file: Filed) => PAYMENT_FILE.test(describe(file));
const isAgreement = (file: Filed) =>
	!NOT_AGREEMENT_KINDS.has(file.kind ?? "") &&
	!NOT_AGREEMENT.test(file.name) &&
	(AGREEMENT_KINDS.has(file.kind ?? "") || AGREEMENT_NAME.test(file.name));
const closingFile = (file: Filed) =>
	isClosingStatement(file) || isEstoppel(file) || isPaymentFile(file);

/** The newest version of each filed document, newest first. */
function currentFiles(documents: Filed[]) {
	const replaced = new Set(documents.map(({ supersedes_id }) => supersedes_id));
	return documents.filter(({ id }) => !replaced.has(id));
}

function applies(subject: Subject) {
	return (
		subject.cohort === "open" &&
		!subject.parked &&
		(CLOSING_PHASES.has(subject.phase ?? "") ||
			currentFiles(subject.documents).some(closingFile))
	);
}

function relevantFiles(subject: Subject) {
	return currentFiles(subject.documents)
		.filter((file) => closingFile(file) || isAgreement(file))
		.slice(0, FILE_CAP);
}

// E-signature services stamp their own marks into the page text; a wet signature leaves none.
const SIGNED_MARK =
	/docusign envelope id|\/s\/\s*[a-z]|electronically signed|digitally signed|e-?signed by|signed by:?\s+[a-z]|dotloop verified|adobe (?:acrobat )?sign/i;
const BLANK_SIGNATURE =
	/\b(?:signature|signed|by|buyer|seller|purchaser|borrower|tenant|landlord|lessee|lessor)\s*:?\s*_{4,}|_{6,}\s*\n\s*(?:signature|buyer|seller|purchaser|borrower|tenant|landlord)\b/i;

const unreadableReason = (file: FiledText | undefined) =>
	!file || file.status === null
		? "no page text has been read yet"
		: file.status !== "produced" ||
				file.coverage === "no_text" ||
				file.coverage === "unavailable"
			? "no page has readable text"
			: null;

export function signatureOf(file: FiledText | undefined): {
	signature: ClosingSignature;
	reason: string;
} {
	const unreadable = unreadableReason(file);
	if (unreadable || !file)
		return { signature: "unreadable", reason: unreadable ?? "" };
	const text = (file.pages ?? []).join("\n");
	if (BLANK_SIGNATURE.test(text))
		return { signature: "unsigned", reason: "a signature line is blank" };
	if (file.coverage === "partial")
		return {
			signature: "unreadable",
			reason: "some pages have no readable text",
		};
	return SIGNED_MARK.test(text)
		? { signature: "signed", reason: "the page text carries a signature mark" }
		: {
				signature: "unverified",
				reason: "no signature mark was found in the page text",
			};
}

function closingDocument(
	file: Filed,
	text: FiledText | undefined,
): ClosingDocument {
	return {
		id: file.id,
		name: file.name,
		kind: file.kind,
		version: file.version,
		...signatureOf(text),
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

const PAYMENT_WORDS =
	/\b(?:wire|wiring|routing|aba|ach|swift|beneficiary bank|escrow account|remit(?:tance)?)\b|\b(?:account|acct)\s*(?:number|no\.?|#)/i;
const CHANGED_PAYMENT =
	/\b(?:updated|new|revised|changed|amended|corrected|different|replacement)\s+(?:wire|wiring|routing|bank(?:ing)?|account|payment|remittance)\b|\b(?:disregard|ignore)\s+(?:the\s+|our\s+|my\s+)?(?:previous|prior|earlier|old)\b|\b(?:bank|account|routing|wire|wiring)(?:\s+(?:details|information|info|instructions))?\s+(?:has|have)\s+changed\b/i;
const ROUTING = /\b(?:routing|aba|rtn)\b[^0-9\n]{0,30}(\d{9})\b/gi;
const ACCOUNT =
	/\b(?:account|acct)\s*(?:number|no\.?|#|:)\s*[:#]?\s*(\d[\d -]{2,18}\d)\b/gi;

const digits = (text: string, pattern: RegExp) =>
	new Set(
		[...text.matchAll(pattern)].map((hit) => (hit[1] ?? "").replace(/\D/g, "")),
	);
const ending = (number: string) => `ending ${number.slice(-4)}`;

type PaymentSource = { label: string; text: string };

function paymentCheck(sources: PaymentSource[]): PlanClosingRoom["payment"] {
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
	return {
		alerts: [...changed, ...conflicts],
		mentions: read.length,
		unreadable: [],
	};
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

function contact(role: string, subject: Subject) {
	return subject.participants.filter((party) => party.role === role);
}

const contactLine = ({ name, email, phone }: Subject["participants"][number]) =>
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
const contacts = (parties: Subject["participants"]) =>
	parties.map(contactLine).join("; ");

function executedItem({ kind, lease, closed_value }: Subject): Item {
	if (kind === "lease")
		return lease?.executed_on
			? item(
					"executed_comparable",
					"ready",
					`Executed lease recorded, signed ${lease.executed_on}.`,
				)
			: item(
					"executed_comparable",
					"missing",
					"No executed lease terms recorded.",
				);
	return closed_value !== null
		? item("executed_comparable", "ready", "Final sale value recorded.")
		: item("executed_comparable", "missing", "No final sale terms recorded.");
}

function readinessOf(
	subject: Subject,
	found: {
		entityNamed: boolean;
		attorneys: Subject["participants"];
		titles: Subject["participants"];
		cpas: Subject["participants"];
		conditions: string[];
		signed: ClosingDocument[];
		estoppels: ClosingDocument[];
		agreements: ClosingDocument[];
		dates: PlanClosingRoom["dates"];
		purchase: boolean;
		leaseBack: boolean;
	},
): Item[] {
	const client = subject.client_name;
	const {
		attorneys,
		titles,
		cpas,
		conditions,
		signed,
		estoppels,
		agreements,
		dates,
	} = found;
	const proposed = dates.filter(({ status }) => status === "proposed").length;
	return [
		!client
			? item("entity", "missing", "No client entity on file.")
			: found.entityNamed
				? item(
						"entity",
						"ready",
						`${client} appears in the final agreement text.`,
					)
				: item(
						"entity",
						"verify",
						`${client} is the client on file. Confirm it matches the signing entity in the final agreements.`,
					),
		attorneys.length
			? item("attorney", "ready", contacts(attorneys))
			: item("attorney", "missing", "No attorney on file."),
		titles.length
			? item("title", "ready", contacts(titles))
			: subject.kind === "lease"
				? item(
						"title",
						"not_applicable",
						"No title contact on file. Add one if this lease closes through title.",
					)
				: item("title", "missing", "No title contact on file."),
		conditions.length
			? item(
					"conditions",
					"verify",
					`${conditions.length} open ${conditions.length === 1 ? "step" : "steps"}.`,
				)
			: item("conditions", "ready", "No open steps."),
		!signed.length
			? item(
					"signatures",
					"missing",
					"No final agreement or closing statement filed.",
				)
			: item(
					"signatures",
					signed.some(({ signature }) => signature === "unsigned")
						? "missing"
						: allSigned(signed)
							? "ready"
							: "verify",
					signatureList(signed),
				),
		subject.kind === "land"
			? item("estoppel", "not_applicable", "Not used for a land deal.")
			: estoppels.length
				? item(
						"estoppel",
						allSigned(estoppels) ? "ready" : "verify",
						signatureList(estoppels),
					)
				: item(
						"estoppel",
						"verify",
						"No estoppel filed. Confirm whether one is required.",
					),
		dates.length
			? item(
					"critical_dates",
					proposed ? "verify" : "ready",
					`${dates.length} open, ${proposed} still proposed.`,
				)
			: item("critical_dates", "missing", "No open critical dates recorded."),
		agreements.length
			? item(
					"final_agreements",
					allSigned(agreements) ? "ready" : "verify",
					agreements
						.map(({ name, version }) => `${name} version ${version}`)
						.join("; "),
				)
			: item("final_agreements", "missing", "No final agreement filed."),
		executedItem(subject),
		found.purchase || found.leaseBack
			? item(
					"cpa_lease_back",
					"verify",
					[
						cpas.length ? `CPA on file: ${contacts(cpas)}.` : "No CPA on file.",
						found.leaseBack ? "A lease-back is part of this deal." : "",
					]
						.filter(Boolean)
						.join(" "),
				)
			: item(
					"cpa_lease_back",
					"not_applicable",
					"No purchase or lease-back on this deal.",
				),
	];
}

/** Builds the closing room from what the deal page already read plus filed page text and payment emails. */
export function closingRoomOf(
	subject: Subject,
	facts: ClosingFacts,
): PlanClosingRoom {
	const texts = new Map(facts.files.map((file) => [file.id, file]));
	const files = relevantFiles(subject);
	const statementFile = files.find(isClosingStatement);
	const statement =
		statementFile &&
		closingDocument(statementFile, texts.get(statementFile.id));
	const agreements = files
		.filter(
			(file) =>
				isAgreement(file) && !isClosingStatement(file) && !isEstoppel(file),
		)
		.map((file) => closingDocument(file, texts.get(file.id)));
	const estoppels = files
		.filter(isEstoppel)
		.map((file) => closingDocument(file, texts.get(file.id)));
	const signed = [
		...agreements,
		...estoppels,
		...(statement ? [statement] : []),
	];
	const attorneys = contact("attorney", subject);
	const titles = contact("title", subject);
	const cpas = [...contact("cpa", subject), ...contact("accountant", subject)];
	const conditions = subject.next_actions
		.filter(({ status }) => status === "open")
		.map(({ display_title, due_on }) =>
			[display_title ?? "Untitled step", due_on && `due ${due_on}`]
				.filter(Boolean)
				.join(" · "),
		);
	const dates = subject.critical_dates.flatMap(
		({ id, label, due_on, status }) =>
			due_on && (status === "open" || status === "proposed")
				? [
						{
							id,
							label,
							on: due_on,
							status:
								status === "open"
									? ("confirmed" as const)
									: ("proposed" as const),
						},
					]
				: [],
	);
	const agreementText = agreements
		.map(({ id }) => (texts.get(id)?.pages ?? []).join("\n").toLowerCase())
		.join("\n");
	const client = subject.client_name;
	const entityNamed =
		client !== null && agreementText.includes(client.toLowerCase());
	const leaseBack =
		subject.kind === "sale_leaseback" ||
		[
			...subject.thread.map(({ text }) => text),
			...subject.offers.map(({ other_terms }) => other_terms),
			...subject.next_actions.map(({ display_title }) => display_title),
			...subject.documents.map(({ name }) => name),
		].some((text) => text !== null && LEASE_BACK.test(text));
	const purchase =
		subject.kind !== null &&
		subject.kind !== "lease" &&
		subject.kind !== "land";
	const estoppelApplies = subject.kind !== "land";
	const questions = [
		...(client && !entityNamed
			? [`Is ${client} the exact entity signing at closing?`]
			: []),
		...(purchase && !cpas.length
			? [
					"Has the client's CPA reviewed the purchase structure and the buying entity?",
				]
			: []),
		...(leaseBack
			? [
					"Do the final agreements state the lease-back rent, term and start date?",
				]
			: []),
		...(estoppelApplies && !estoppels.length
			? [
					"Is an estoppel certificate required before closing, and who is collecting it?",
				]
			: []),
		...(statement && statement.signature !== "signed"
			? ["When will the signed closing statement be filed?"]
			: []),
	];
	const readiness = readinessOf(subject, {
		entityNamed,
		attorneys,
		titles,
		cpas,
		conditions,
		signed,
		estoppels,
		agreements,
		dates,
		purchase,
		leaseBack,
	});
	const unreadable = files
		.filter((file) => isClosingStatement(file) || isPaymentFile(file))
		.flatMap((file) => {
			const reason =
				unreadableReason(texts.get(file.id)) ??
				(texts.get(file.id)?.coverage === "partial"
					? "some pages have no readable text"
					: null);
			return reason ? [{ id: file.id, name: file.name, reason }] : [];
		});
	const named = new Map(files.map((file) => [file.id, file.name]));
	const payment = paymentCheck([
		...facts.emails.map((email) => ({
			label: `the email "${email.subject}" from ${email.sender} on ${email.happened_at.slice(0, 10)}`,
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
	]);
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
		dates,
		conditions,
		questions,
		payment: { ...payment, unreadable },
		packets: packetsOf(subject, {
			readiness,
			statement: statementMessages[state],
			dates,
			conditions,
			questions,
			attorneys,
			titles,
			documents: signed,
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
		attorneys: Subject["participants"];
		titles: Subject["participants"];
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
	if (!applies(subject)) return;
	const fileIds = relevantFiles(subject).map(({ id }) => id);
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
					and (e.subject || ' ' || e.body) ~* '(wire|wiring|routing|\\maba\\M|\\mach\\M|swift|account (number|no|#)|escrow|remit)'
					and ${sourceInMailbox(sql`e.activity_id`, userId)}
				order by a.happened_at desc, a.id desc
				limit ${EMAIL_CAP}
			) m) as emails
	`.execute(db);
	return closingRoomOf(subject, facts ?? { files: [], emails: [] });
}
