import type { Transaction } from "kysely";
import {
	type CandidateInput,
	type EvidenceRef,
	type Presentation,
	presentationSchema,
} from "../../../shared/presentation.ts";
import { approvedBrandSchema } from "../../../shared/presentation-release.ts";
import { Refusal } from "../../answer.ts";
import { nextTransaction } from "../../next-connection.ts";
import type { DB } from "../../next-database.d.ts";
import { stampNextSave } from "../../next-save.ts";
import { SaveRefusal } from "../../save.ts";
import { invalidPresentation } from "./contract.ts";

async function requirePresentationDeal(tx: Transaction<DB>, deal: string) {
	const row = await tx
		.selectFrom("deal")
		.select("id")
		.where("id", "=", deal)
		.executeTakeFirst();
	if (!row) throw new SaveRefusal(new Refusal(404, "not_found"));
}

export function readPresentationDeal<T>(
	database: string,
	user: string,
	deal: string,
	read: (tx: Transaction<DB>) => Promise<T>,
) {
	return nextTransaction(database, "job", async (tx) => {
		await stampNextSave(tx, { user });
		await requirePresentationDeal(tx, deal);
		return read(tx);
	});
}

export async function readPresentation(tx: Transaction<DB>, deal: string) {
	const row = await tx
		.selectFrom("deal_presentation_revision")
		.select(["revision", "presentation"])
		.where("deal_id", "=", deal)
		.orderBy("revision", "desc")
		.limit(1)
		.executeTakeFirst();
	return {
		revision: row?.revision ?? 0,
		presentation: row
			? presentationSchema.parse(row.presentation)
			: ({
					candidates: {},
					websiteOrder: [],
					brand: { kind: "practice" },
				} satisfies Presentation),
	};
}

export function linkedPresentationProperties(
	tx: Transaction<DB>,
	deal: string,
) {
	return tx
		.selectFrom("deal_property as linked")
		.innerJoin("property", "property.id", "linked.property_id")
		.select(["property.id", "property.address", "property.name"])
		.where("linked.deal_id", "=", deal)
		.orderBy("property.address")
		.orderBy("property.id")
		.execute();
}

function candidateEvidence(candidate: CandidateInput) {
	const evidence = [candidate.source];
	if (candidate.locator) evidence.push(candidate.locator.source);
	for (const fact of Object.values(candidate.facts)) {
		if (fact?.state === "sourced") evidence.push(...fact.evidence);
		if (fact?.state === "conflict") {
			for (const choice of fact.choices) evidence.push(...choice.evidence);
		}
	}
	return evidence;
}

function evidenceDocuments(evidence: readonly EvidenceRef[]) {
	return evidence.flatMap((source) =>
		source.kind !== "research" && source.documentId ? [source.documentId] : [],
	);
}

async function validateEvidence(
	tx: Transaction<DB>,
	deal: string,
	evidence: readonly EvidenceRef[],
) {
	const ids = [...new Set(evidenceDocuments(evidence))];
	if (!ids.length) return;
	const rows = await tx
		.selectFrom("document")
		.select(["id", "sha256", "content_type"])
		.where("deal_id", "=", deal)
		.where("id", "in", ids)
		.execute();
	if (rows.length !== ids.length) invalidPresentation("evidence");
	const documents = new Map(rows.map((row) => [row.id, row]));
	for (const source of evidence) {
		if (source.kind !== "listing") continue;
		const document = documents.get(source.documentId);
		if (
			document?.sha256 !== source.digest ||
			document.content_type !== "application/pdf"
		)
			invalidPresentation("evidence");
	}
}

export async function validateCandidates(
	tx: Transaction<DB>,
	deal: string,
	candidates: readonly CandidateInput[],
) {
	const properties = [
		...new Set(
			candidates.flatMap(({ propertyId }) => (propertyId ? [propertyId] : [])),
		),
	];
	if (properties.length) {
		const links = await tx
			.selectFrom("deal_property")
			.select("property_id")
			.where("deal_id", "=", deal)
			.where("property_id", "in", properties)
			.execute();
		if (links.length !== properties.length) invalidPresentation("propertyId");
	}
	const crops = [
		...new Set(
			candidates.flatMap(({ media }) => media.map(({ cropId }) => cropId)),
		),
	];
	if (crops.length) {
		const assets = await tx
			.selectFrom("deal_presentation_crop")
			.select(["id", "document_id"])
			.where("deal_id", "=", deal)
			.where("id", "in", crops)
			.execute();
		const files = new Map(
			assets.map(({ id, document_id }) => [id, document_id]),
		);
		for (const candidate of candidates) {
			const evidence = new Set(evidenceDocuments(candidateEvidence(candidate)));
			if (
				candidate.media.some(
					({ cropId }) => !evidence.has(files.get(cropId) ?? ""),
				)
			)
				invalidPresentation("media");
		}
	}
	await validateEvidence(tx, deal, candidates.flatMap(candidateEvidence));
}

export async function validatePresentation(
	tx: Transaction<DB>,
	deal: string,
	draft: Presentation,
) {
	if (!presentationSchema.safeParse(draft).success)
		invalidPresentation("presentation");
	await validateCandidates(tx, deal, Object.values(draft.candidates));
	if (draft.brand.kind === "approved") {
		const brand = await tx
			.selectFrom("presentation_approved_brand")
			.select("profile")
			.where("id", "=", draft.brand.brandId)
			.executeTakeFirst();
		if (!approvedBrandSchema.safeParse(brand?.profile).success)
			invalidPresentation("brand");
	}
	if (!draft.tour) return;
	const { target, stops } = draft.tour;
	if ("planId" in target) {
		const plan = await tx
			.selectFrom("tour_plan")
			.select("id")
			.where("id", "=", target.planId)
			.where("deal_id", "=", deal)
			.executeTakeFirst();
		if (!plan) invalidPresentation("tour");
	}
	await validateEvidence(
		tx,
		deal,
		stops.flatMap(({ destination }) =>
			destination.state === "reviewed" ? [destination.source] : [],
		),
	);
}
