import { sql, type Transaction } from "kysely";
import type {
	PlaybookRepresentation,
	RepresentationAgreement,
	RepresentationFile,
} from "../../shared/deal-playbook.ts";
import type { DB } from "../next-database.d.ts";

const sentAgreementKind = "representation_agreement";
const signedAgreementKind = "signed_representation_agreement";

type FiledAgreement = RepresentationFile & { kind: string };

const fileOf = ({ document_id, name, version }: FiledAgreement) => ({
	document_id,
	name,
	version,
});

// Newest filing first. A sent agreement filed after the signed one is a replacement still awaiting signatures.
export function agreementOf(
	latestFirst: readonly FiledAgreement[],
): RepresentationAgreement {
	const [latest] = latestFirst;
	if (!latest) return { status: "none" };
	if (latest.kind === signedAgreementKind)
		return { status: "executed", signed: fileOf(latest) };
	const signed = latestFirst.find(({ kind }) => kind === signedAgreementKind);
	return signed
		? {
				status: "replacement_sent",
				signed: fileOf(signed),
				sent: fileOf(latest),
			}
		: { status: "sent", sent: fileOf(latest) };
}

async function readAgreements(db: Transaction<DB>, deals: string[]) {
	const { rows } = await sql<FiledAgreement & { deal_id: string }>`
		select d.deal_id, d.id as document_id, d.name, d.version, d.kind
		from document d
		where d.deal_id = any(${deals}::uuid[]) and d.kind in (${sentAgreementKind}, ${signedAgreementKind})
		order by d.created_at desc, (d.kind = ${signedAgreementKind}) desc, d.id
	`.execute(db);
	return Map.groupBy(rows, ({ deal_id }) => deal_id);
}

export async function readAgreement(db: Transaction<DB>, deal: string) {
	return agreementOf((await readAgreements(db, [deal])).get(deal) ?? []);
}

// Only a signed agreement or a partner's recorded waiver settles who may be approached.
export function representationOf(
	agreement: RepresentationAgreement,
	skip_reason: string | null,
): PlaybookRepresentation {
	return {
		agreement,
		skip_reason,
		outreach:
			agreement.status === "executed" || skip_reason !== null
				? "clear"
				: "unconfirmed",
	};
}

export async function readRepresentations(
	db: Transaction<DB>,
	deals: string[],
) {
	const files = await readAgreements(db, deals);
	const { rows: progress } = await sql<{
		deal_id: string;
		skip_reason: string | null;
	}>`
		select deal_id, skip_reason from deal_todo_progress
		where deal_id = any(${deals}::uuid[]) and todo_key = 'representation'
	`.execute(db);
	const skips = new Map(progress.map((row) => [row.deal_id, row.skip_reason]));
	return new Map(
		deals.map((deal) => [
			deal,
			representationOf(
				agreementOf(files.get(deal) ?? []),
				skips.get(deal) ?? null,
			),
		]),
	);
}

export async function readRepresentation(db: Transaction<DB>, deal: string) {
	const read = (await readRepresentations(db, [deal])).get(deal);
	if (!read) throw new Error("Representation was not read");
	return read;
}

export function agreementId(agreement: RepresentationAgreement) {
	switch (agreement.status) {
		case "none":
			return null;
		case "executed":
			return agreement.signed.document_id;
		default:
			return agreement.sent.document_id;
	}
}
