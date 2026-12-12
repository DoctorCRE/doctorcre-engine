import { sql, type Transaction } from "kysely";
import type {
	ClauseResolution,
	ContractComparison,
	ContractEvidence,
	ContractFinding,
	ContractSource,
} from "../../shared/contract-comparison.ts";
import { recordActivity } from "../activity/next-record.ts";
import { Refusal } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
import { ACTING_USER } from "../next-save.ts";
import { SaveRefusal, sortedHash } from "../save.ts";

type Tx = Transaction<DB>;
type Source = ContractSource & { pages: string[] };
type File = Source & { kind: string; supersedes_id: string | null };
export const resolutionVerb = "resolve-contract-clause";

const topics: [string, RegExp, string][] = [
	["Use", /\buse\b/i, "Does the permitted use cover all planned activities?"],
	[
		"Assignment",
		/\b(assign(?:ment|s|ed)?|subleas\w*|sublet)\b/i,
		"Can the agreement be assigned without consent?",
	],
	["Guaranty", /\bguarant\w*\b/i, "What liability does the guarantor retain?"],
	[
		"Options",
		/\b(options?|renewals?|extensions?)\b/i,
		"Which renewal or termination rights and notice periods apply?",
	],
	[
		"Tenant improvements",
		/\b(tenant improvements?|ti|build[ -]?out)\b/i,
		"Who pays for improvements above the allowance?",
	],
	[
		"Delivery",
		/\b(deliver(?:y|ed)?|possession)\b/i,
		"Could the delivery date delay occupancy?",
	],
	[
		"Exclusivity",
		/\bexclusiv(?:ity|e)\b/i,
		"Could a competitor occupy nearby space?",
	],
	["Purchase price", /\bpurchase price\b/i, "How much is due at closing?"],
	["Base rent", /\bbase rent\b/i, "What rent must the tenant pay?"],
	["Term", /\b(?:lease )?term\b/i, "How long is the commitment?"],
];

function reference({
	label,
	document_id,
	extraction_id,
}: Source): ContractSource {
	return { label, document_id, extraction_id };
}

function unreadable(text: string) {
	return (
		!/\p{L}/u.test(text) ||
		/^\W*(?:scan(?:ned)?(?: page| image)?(?: [0-9]+)?|image[ -]only|unreadable|blank(?: page)?|no text|page [0-9]+(?: of [0-9]+)?)\W*$/i.test(
			text,
		)
	);
}

function* passages(text: string) {
	let quote = "";
	let ended = false;
	for (const part of text.split(/(?<=\n)|(?<=[.;])(?=\s)/)) {
		if (quote && (ended || topics.some(([, pattern]) => pattern.test(part)))) {
			yield quote.trim();
			quote = "";
		}
		quote += part;
		ended = /[.;]\s*$/.test(part);
	}
	if (quote.trim()) yield quote.trim();
}

function indexSource(source: Source) {
	const missing: ContractComparison["unreadable"] = [];
	const evidence: (ContractEvidence & { quote: string })[] = [];
	const pages = source.pages.length ? source.pages : [""];
	for (const [index, text] of pages.entries()) {
		const page = source.document_id && source.pages.length ? index + 1 : null;
		const location = { ...reference(source), page };
		if (unreadable(text)) {
			missing.push({ ...location, status: "unreadable" });
			continue;
		}
		for (const quote of passages(text)) evidence.push({ ...location, quote });
	}
	const clauses = new Map(
		topics.map(([name, pattern]) => [
			name,
			evidence.filter((item) => pattern.test(item.quote)),
		]),
	);
	return { source, missing, clauses };
}

function scope(source: Source): ContractEvidence {
	const count = source.pages.length;
	const range = source.document_id && count > 1 ? ` (pp. 1-${count})` : "";
	return {
		...reference(source),
		label: source.label + range,
		page: source.document_id && count === 1 ? 1 : null,
		quote: null,
	};
}

function wording(items: ContractEvidence[]) {
	return items
		.map((item) => item.quote?.toLowerCase().replace(/\s+/g, " "))
		.join("\n");
}

type Indexed = ReturnType<typeof indexSource>;

function difference(
	before: ContractEvidence[][],
	current: ContractEvidence[],
	allowOmission: boolean,
	allowAddition: boolean,
) {
	const earlier = before.filter((items) => items.length);
	if (!current.length)
		return earlier.length && allowOmission ? "omitted" : null;
	if (!earlier.length) return allowAddition ? "added" : null;
	const text = wording(current);
	return earlier.some((items) => wording(items) !== text) ? "changed" : null;
}

// One final decision per clause and exact set of sources, even across concurrent reviews.
function decisionKey(version: string, clause: string) {
	const hash = sortedHash({ version, clause });
	return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}`;
}

function hasCap(items: ContractEvidence[]) {
	const text = wording(items);
	return (
		/\b(cap(?:ped)?|limited to|not (?:to )?exceed|maximum)\b/i.test(text) &&
		!/\b(no cap|without (?:a )?cap|not capped|no maximum)\b/i.test(text)
	);
}

function compare(
	offerId: string,
	sources: Indexed[],
	incoming: Indexed,
	amendment: boolean,
) {
	const findings: ContractFinding[] = [];
	const version = sortedHash({
		resolutionVerb,
		offerId,
		sources: sources.map((item) => item.source),
		draft: incoming.source,
	});
	const complete = !incoming.missing.length;
	const priorComplete = sources.every((item) => !item.missing.length);

	for (const [clause, , question] of topics) {
		const before = sources.map((item) => item.clauses.get(clause) ?? []);
		const current = incoming.clauses.get(clause) ?? [];
		const status = difference(
			before,
			current,
			complete && !amendment,
			priorComplete,
		);
		if (!status) continue;
		const previous = before.flat();
		const missingCap =
			clause === "Guaranty" && complete && hasCap(previous) && !hasCap(current);
		findings.push({
			id: decisionKey(version, clause),
			clause,
			status,
			impact: missingCap
				? "Guaranty cap not found. Should the liability limit be restored?"
				: question,
			evidence: [
				...(previous.length
					? previous
					: sources.map((item) => scope(item.source))),
				...(current.length ? current : [scope(incoming.source)]),
			],
			resolution: null,
		});
	}
	return findings;
}

function citation(item: ContractSource & { page: number | null }) {
	return item.label + (item.page === null ? "" : ` p. ${item.page}`);
}

function counselDraft(
	round: number,
	draft: File,
	findings: ContractFinding[],
	missing: ContractComparison["unreadable"],
) {
	const open = findings.filter((row) => !row.resolution);
	const questions = [
		...missing.map(
			(item) =>
				`${citation(item)} is unreadable. Can you supply readable text?`,
		),
		...open.map((item) => `${item.clause} (${item.status}). ${item.impact}`),
	];
	const evidence = open.map((item) =>
		[
			item.clause,
			...item.evidence.map(
				(source) =>
					`${citation(source)}: ${source.quote ?? "No matching wording found"}`,
			),
		].join("\n"),
	);
	return {
		questions,
		transmittal: [
			`Please review ${draft.label} against agreed offer round ${round}.`,
			...evidence,
			"Unresolved questions",
			questions.join("\n") ||
				"No open questions identified. Please verify the terms.",
		].join("\n\n"),
	};
}

async function files(tx: Tx, deal: string, ids: string[], extraction?: string) {
	if (!ids.length) return [];
	const { rows } = await sql<File>`
		select d.id as document_id, d.name || ' v' || d.version as label, d.kind, d.supersedes_id,
			e.id as extraction_id, coalesce(e.pages,'{}') as pages
		from document d left join lateral (
			select id,pages from document_extraction
			where deal_id=d.deal_id and document_id=d.id and status in ('produced','no_text')
				and (${extraction ?? null}::uuid is null or id=${extraction ?? null}::uuid)
			order by (status='produced') desc, extracted_at desc, id desc limit 1
		) e on true
		where d.deal_id=${deal} and d.id=any(${ids}::uuid[]) order by d.id`.execute(
		tx,
	);
	return rows;
}

async function canResolve(tx: Tx, deal: string) {
	const {
		rows: [user],
	} = await sql<{ allowed: boolean }>`
		select is_account_partner or exists(select from deal_party where deal_id=${deal}
			and party_id=u.id and role='attorney') as allowed
		from app_user u where id=${ACTING_USER} and nullif(current_setting('engine.job',true),'') is null`.execute(
		tx,
	);
	return user?.allowed === true;
}

export async function readContractComparison(
	tx: Tx,
	deal: string,
	document: string,
	extraction?: string,
): Promise<ContractComparison | Refusal> {
	const [draft] = await files(tx, deal, [document], extraction);
	if (!draft || (extraction && draft.extraction_id !== extraction))
		return new Refusal(404, "not_found");
	const {
		rows: [offer],
	} = await sql<{
		id: string;
		round: number;
		terms: string;
		documents: string[];
		previous: string | null;
	}>`
		select o.id,o.round,concat_ws(E'\\n',o.other_terms,
			'TI: $'||o.ti_per_sf||'/SF','Base rent: $'||o.rent_per_sf_yr||'/SF','Term: '||o.term_months||' months') as terms,
			array(select document_id from offer_document where offer_id=o.id) as documents,
			coalesce(previous.document_id, active.document_id) as previous
		from offer o
		left join lease l on l.deal_id=o.deal_id
		left join lease_version v on v.lease_id=l.id and v.document_id=${document}
		left join lease_version previous on previous.lease_id=l.id and previous.version=v.previous_version
		left join current_lease active on active.lease_id=l.id and v.id is null and ${draft.kind}='amendment'
		where o.deal_id=${deal} and case when v.offer_id is not null then o.id=v.offer_id else o.status='accepted' end
		order by v.version desc limit 1`.execute(tx);
	if (!offer) return new Refusal(409, "target_changed");
	const agreed: Source[] = (await files(tx, deal, offer.documents)).map(
		(file) => ({
			...file,
			label: `Agreed round ${offer.round}, ${file.label}`,
		}),
	);
	if (offer.terms.trim())
		agreed.push({
			label: `Agreed offer round ${offer.round}`,
			document_id: null,
			extraction_id: null,
			pages: [offer.terms],
		});
	if (!agreed.length) return new Refusal(409, "target_changed");
	const previous = [draft.supersedes_id, offer.previous].filter(
		(id): id is string => !!id,
	);
	const prior = (await files(tx, deal, previous)).map((file) => ({
		...file,
		label: `Prior ${file.label}`,
	}));
	const sources = [...agreed, ...prior].map(indexSource);
	const incoming = indexSource(draft);
	const missing = [...sources, incoming].flatMap((item) => item.missing);
	const findings = compare(
		offer.id,
		sources,
		incoming,
		draft.kind === "amendment",
	);
	if (findings.length) {
		const recorded = await tx
			.selectFrom("save_receipt")
			.select([
				"idempotency_key",
				sql<string>`answer->>'resolution'`.as("resolution"),
			])
			.where("verb", "=", resolutionVerb)
			.where(
				"idempotency_key",
				"in",
				findings.map((row) => row.id),
			)
			.limit(findings.length)
			.execute();
		for (const row of findings)
			row.resolution =
				recorded.find((item) => item.idempotency_key === row.id)?.resolution ??
				null;
	}
	return {
		offer_id: offer.id,
		round: offer.round,
		draft: reference(draft),
		can_resolve: await canResolve(tx, deal),
		findings,
		unreadable: missing,
		...counselDraft(offer.round, draft, findings, missing),
	};
}

export async function resolveContractClause(
	tx: Tx,
	deal: string,
	document: string,
	input: ClauseResolution,
) {
	const review = await readContractComparison(
		tx,
		deal,
		document,
		input.extraction_id,
	);
	if (review instanceof Refusal) throw new SaveRefusal(review);
	if (!review.can_resolve)
		throw new SaveRefusal(new Refusal(403, "AUTHORIZATION_REFUSED"));
	const finding = review.findings.find(
		(row) => row.id === input.idempotency_key,
	);
	if (!finding) throw new SaveRefusal(new Refusal(409, "target_changed"));
	const { activity_id } = await recordActivity(tx, {
		idempotency_key: input.idempotency_key,
		kind: "note",
		about: [{ deal_id: deal }],
		summary: `${review.draft.label}, agreed round ${review.round}. Final ${finding.clause} resolution: ${input.resolution}`,
		from_party_id: null,
		reached: null,
		email: null,
	});
	return {
		activity_id,
		offer_id: review.offer_id,
		clause: finding.clause,
		resolution: input.resolution,
	};
}
