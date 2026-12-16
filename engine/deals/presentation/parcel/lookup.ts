import type {
	EvidenceRef,
	Fact,
	ListingFacts,
	Presentation,
	PresentationEdit,
} from "../../../../shared/presentation.ts";
import { queryAustinZoning } from "./austin-zoning.ts";
import {
	candidateIdentityKey,
	PARCEL_ADAPTER_VERSION,
	type ParcelLookupRequest,
	type ParcelLookupResult,
	type ParcelSourceStatus,
	type ParcelTaxSummary,
	parcelLookupRequestSchema,
	parcelLookupResultSchema,
	type RollStatus,
	resolveJurisdiction,
	todayIsoDate,
} from "./contract.ts";
import { queryStratMap } from "./stratmap.ts";
import { queryTravisAppraisal, queryTravisTax } from "./travis-appraisal.ts";

export type ParcelLookupOptions = {
	fetchImpl?: typeof fetch;
	retrievedOn?: string;
	stratmapUrl?: string;
	travisAppraisalBaseUrl?: string;
	travisTaxBaseUrl?: string;
	austinZoningUrl?: string;
	timeoutMs?: number;
};

type SourcedFact<T> = Extract<Fact<T>, { state: "sourced" }>;

function factValueKey(value: unknown): string {
	if (Array.isArray(value)) {
		return JSON.stringify(
			value.map((item) =>
				typeof item === "string" ? item.trim().toUpperCase() : item,
			),
		);
	}
	if (typeof value === "string")
		return JSON.stringify(value.trim().toUpperCase());
	if (typeof value === "object" && value !== null) {
		const entries = Object.entries(value).sort(([a], [b]) =>
			a.localeCompare(b),
		);
		return JSON.stringify(entries);
	}
	return JSON.stringify(value);
}

function evidenceKey(ref: EvidenceRef): string {
	switch (ref.kind) {
		case "listing":
			return `listing:${ref.documentId}:${ref.digest}:${ref.page}:${ref.anchor}`;
		case "research":
			return `research:${ref.provider}:${ref.dataset}:${ref.recordKey}:${ref.field}`;
		case "partner":
			return `partner:${ref.rowKey}:${ref.attestation}`;
	}
}

function mergeEvidence(
	existing: readonly [EvidenceRef, ...EvidenceRef[]],
	incoming: readonly [EvidenceRef, ...EvidenceRef[]],
): [EvidenceRef, ...EvidenceRef[]] {
	const seen = new Set(existing.map(evidenceKey));
	const merged: [EvidenceRef, ...EvidenceRef[]] = [...existing];
	for (const ref of incoming) {
		const key = evidenceKey(ref);
		if (seen.has(key)) continue;
		if (merged.length >= 12) break;
		seen.add(key);
		merged.push(ref);
	}
	return merged;
}

function foldSourcedChoice<T>(
	existing: Fact<T> | undefined,
	incoming: SourcedFact<T>,
): Fact<T> {
	if (!existing || existing.state === "unknown") return incoming;
	const incomingKey = factValueKey(incoming.value);
	if (existing.state === "sourced") {
		if (factValueKey(existing.value) === incomingKey) {
			return {
				state: "sourced",
				value: existing.value,
				evidence: mergeEvidence(existing.evidence, incoming.evidence),
			};
		}
		return { state: "conflict", choices: [existing, incoming] };
	}
	let matched = false;
	const updated = existing.choices.map((choice) => {
		if (factValueKey(choice.value) !== incomingKey) return choice;
		matched = true;
		return {
			state: "sourced" as const,
			value: choice.value,
			evidence: mergeEvidence(choice.evidence, incoming.evidence),
		};
	});
	if (!matched && updated.length < 12) updated.push(incoming);
	const [first, second, ...rest] = updated;
	if (!first || !second) return incoming;
	return { state: "conflict", choices: [first, second, ...rest] };
}

function mergeSingleFact<T>(
	existing: Fact<T> | undefined,
	incoming: Fact<T> | undefined,
): Fact<T> | undefined {
	if (!incoming) return existing;
	if (incoming.state === "unknown") {
		// Never overwrite a sourced or conflicting MLS/public fact with an unavailable/unknown refresh.
		if (existing && existing.state !== "unknown") return existing;
		return incoming;
	}
	if (incoming.state === "sourced") {
		return foldSourcedChoice(existing, incoming);
	}
	let current = existing;
	for (const choice of incoming.choices) {
		current = foldSourcedChoice(current, choice);
	}
	return current;
}

function combineDistrictFact<T>(
	primary: Fact<T> | undefined,
	secondary: Fact<T> | undefined,
	unknownReason: "unavailable" | "not_reported",
): Fact<T> {
	if (primary?.state === "sourced") {
		if (
			secondary?.state === "sourced" &&
			factValueKey(primary.value) === factValueKey(secondary.value)
		) {
			return {
				state: "sourced",
				value: primary.value,
				evidence: mergeEvidence(primary.evidence, secondary.evidence),
			};
		}
		return primary;
	}
	if (secondary?.state === "sourced") return secondary;
	return { state: "unknown", reason: unknownReason };
}

export function mergeParcelFacts(
	existing: ListingFacts,
	incoming: ListingFacts,
	options: { includeOwnerOfRecord: boolean },
): ListingFacts {
	const parcelId = mergeSingleFact(existing.parcelId, incoming.parcelId);
	const ownerOfRecord = options.includeOwnerOfRecord
		? mergeSingleFact(existing.ownerOfRecord, incoming.ownerOfRecord)
		: existing.ownerOfRecord;
	const assessedValue = mergeSingleFact(
		existing.assessedValue,
		incoming.assessedValue,
	);
	const marketValue = mergeSingleFact(
		existing.marketValue,
		incoming.marketValue,
	);
	const taxableValue = mergeSingleFact(
		existing.taxableValue,
		incoming.taxableValue,
	);
	const buildingArea = mergeSingleFact(
		existing.buildingArea,
		incoming.buildingArea,
	);
	const landArea = mergeSingleFact(existing.landArea, incoming.landArea);
	const yearBuilt = mergeSingleFact(existing.yearBuilt, incoming.yearBuilt);
	const landUse = mergeSingleFact(existing.landUse, incoming.landUse);
	const zoning = mergeSingleFact(existing.zoning, incoming.zoning);
	return {
		...existing,
		...(parcelId !== undefined && { parcelId }),
		...(ownerOfRecord !== undefined && { ownerOfRecord }),
		...(assessedValue !== undefined && { assessedValue }),
		...(marketValue !== undefined && { marketValue }),
		...(taxableValue !== undefined && { taxableValue }),
		...(buildingArea !== undefined && { buildingArea }),
		...(landArea !== undefined && { landArea }),
		...(yearBuilt !== undefined && { yearBuilt }),
		...(landUse !== undefined && { landUse }),
		...(zoning !== undefined && { zoning }),
	};
}

export async function lookupCandidateParcel(
	rawInput: ParcelLookupRequest,
	options: ParcelLookupOptions = {},
): Promise<ParcelLookupResult> {
	const input = parcelLookupRequestSchema.parse(rawInput);
	const retrievedOn = options.retrievedOn ?? todayIsoDate();
	const identityKey = candidateIdentityKey(
		input.candidateId,
		input.identity,
		input.offering,
	);
	const jurisdiction = resolveJurisdiction(input.countyFips);
	if (!jurisdiction) {
		const reason = input.countyFips
			? `County FIPS ${input.countyFips} is not supported for public parcel lookup`
			: "Verified county FIPS is required; city name and sales territory cannot select county";
		return parcelLookupResultSchema.parse({
			status: "unsupported",
			candidateId: input.candidateId,
			baseRevision: input.baseRevision,
			identityKey,
			countyFips: input.countyFips ?? null,
			adapterVersion: PARCEL_ADAPTER_VERSION,
			retrievedOn,
			sources: [],
			reason,
		});
	}

	const sources: ParcelSourceStatus[] = [];
	const stratmap = await queryStratMap(
		{
			countyFips: jurisdiction.fips,
			parcelId: input.parcelId,
			geoId: input.geoId,
			situsStreet: input.identity.address.street,
		},
		{
			...(options.fetchImpl && { fetchImpl: options.fetchImpl }),
			...(options.stratmapUrl && { endpointUrl: options.stratmapUrl }),
			retrievedOn,
			...(options.timeoutMs !== undefined && { timeoutMs: options.timeoutMs }),
		},
	);
	sources.push(stratmap.source);

	if (stratmap.status === "ambiguous") {
		return parcelLookupResultSchema.parse({
			status: "ambiguous",
			candidateId: input.candidateId,
			baseRevision: input.baseRevision,
			identityKey,
			countyFips: jurisdiction.fips,
			adapterVersion: PARCEL_ADAPTER_VERSION,
			retrievedOn,
			sources,
			matches: stratmap.matches,
		});
	}

	const resolvedParcelId =
		stratmap.status === "matched" ? stratmap.parcelId : input.parcelId;

	if (!resolvedParcelId) {
		const status =
			stratmap.status === "unavailable" ? "unavailable" : "no_match";
		const reason =
			stratmap.status === "matched"
				? "No matching parcel found"
				: stratmap.reason;
		return parcelLookupResultSchema.parse({
			status,
			candidateId: input.candidateId,
			baseRevision: input.baseRevision,
			identityKey,
			countyFips: jurisdiction.fips,
			adapterVersion: PARCEL_ADAPTER_VERSION,
			retrievedOn,
			sources,
			reason,
		});
	}

	let travisFacts: ListingFacts = {};
	let rollStatus: RollStatus | undefined;
	let travisGeoId: string | undefined;
	let travisSitus: string | undefined;
	let travisMatched = false;
	let travisUnavailable = false;
	let taxSummary: ParcelTaxSummary | undefined;
	let zoningFact: Fact<string[]> = { state: "unknown", reason: "unavailable" };

	if (jurisdiction.directAppraisal === "travis_cad") {
		const [appraisal, tax, zoning] = await Promise.all([
			queryTravisAppraisal(
				{ countyFips: jurisdiction.fips, accountId: resolvedParcelId },
				{
					...(options.fetchImpl && { fetchImpl: options.fetchImpl }),
					baseUrl: options.travisAppraisalBaseUrl,
					retrievedOn,
					...(options.timeoutMs !== undefined && {
						timeoutMs: options.timeoutMs,
					}),
				},
			),
			queryTravisTax(
				{ countyFips: jurisdiction.fips, accountId: resolvedParcelId },
				{
					...(options.fetchImpl && { fetchImpl: options.fetchImpl }),
					baseUrl: options.travisTaxBaseUrl,
					retrievedOn,
					...(options.timeoutMs !== undefined && {
						timeoutMs: options.timeoutMs,
					}),
				},
			),
			queryAustinZoning(
				{
					countyFips: jurisdiction.fips,
					parcelId: resolvedParcelId,
					geometry:
						stratmap.status === "matched" ? stratmap.geometry : undefined,
				},
				{
					...(options.fetchImpl && { fetchImpl: options.fetchImpl }),
					endpointUrl: options.austinZoningUrl,
					retrievedOn,
					...(options.timeoutMs !== undefined && {
						timeoutMs: options.timeoutMs,
					}),
				},
			),
		]);
		sources.push(appraisal.source, tax.source, zoning.source);
		if (appraisal.status === "matched") {
			travisMatched = true;
			travisFacts = appraisal.facts;
			rollStatus = appraisal.rollStatus;
			travisGeoId = appraisal.geoId;
			travisSitus = appraisal.situsAddress;
		} else if (appraisal.status === "unavailable") {
			travisUnavailable = true;
		}
		if (tax.status === "matched") {
			taxSummary = tax.taxSummary;
		}
		if (zoning.status === "matched") {
			zoningFact = zoning.zoning;
		}
	} else {
		sources.push(
			{
				source: "travis_cad",
				provider: "County Appraisal District",
				status: "unsupported",
				retrievedOn,
				reason: `Direct county appraisal adapter is not yet supported for FIPS ${jurisdiction.fips}`,
			},
			{
				source: "austin_zoning",
				provider: "Municipal Zoning GIS",
				status: "unsupported",
				retrievedOn,
				reason: `Municipal zoning GIS adapter is not yet supported for FIPS ${jurisdiction.fips}`,
			},
		);
	}

	const anyMatched = stratmap.status === "matched" || travisMatched;
	if (!anyMatched) {
		const status =
			stratmap.status === "unavailable" || travisUnavailable
				? "unavailable"
				: "no_match";
		return parcelLookupResultSchema.parse({
			status,
			candidateId: input.candidateId,
			baseRevision: input.baseRevision,
			identityKey,
			countyFips: jurisdiction.fips,
			adapterVersion: PARCEL_ADAPTER_VERSION,
			retrievedOn,
			sources,
			reason:
				status === "unavailable"
					? "Public parcel sources are currently unavailable"
					: "No matching parcel record found for the supplied account",
		});
	}

	const stratFacts = stratmap.status === "matched" ? stratmap.facts : {};
	const appraisalUnknown = travisMatched ? "not_reported" : "unavailable";
	const facts: ListingFacts = {
		parcelId: combineDistrictFact(
			travisFacts.parcelId,
			stratFacts.parcelId,
			"unavailable",
		),
		ownerOfRecord: combineDistrictFact(
			travisFacts.ownerOfRecord,
			stratFacts.ownerOfRecord,
			appraisalUnknown,
		),
		assessedValue: combineDistrictFact(
			travisFacts.assessedValue,
			undefined,
			appraisalUnknown,
		),
		marketValue: combineDistrictFact(
			travisFacts.marketValue,
			stratFacts.marketValue,
			appraisalUnknown,
		),
		taxableValue: combineDistrictFact(
			travisFacts.taxableValue,
			undefined,
			appraisalUnknown,
		),
		buildingArea: combineDistrictFact(
			travisFacts.buildingArea,
			undefined,
			appraisalUnknown,
		),
		landArea: combineDistrictFact(
			travisFacts.landArea,
			stratFacts.landArea,
			appraisalUnknown,
		),
		yearBuilt: combineDistrictFact(
			travisFacts.yearBuilt,
			stratFacts.yearBuilt,
			appraisalUnknown,
		),
		landUse: combineDistrictFact(
			travisFacts.landUse,
			stratFacts.landUse,
			appraisalUnknown,
		),
		zoning: zoningFact,
	};

	const geoId =
		travisGeoId ?? (stratmap.status === "matched" ? stratmap.geoId : undefined);
	const situsAddress =
		travisSitus ??
		(stratmap.status === "matched" ? stratmap.situsAddress : undefined);

	return parcelLookupResultSchema.parse({
		status: "matched",
		candidateId: input.candidateId,
		baseRevision: input.baseRevision,
		identityKey,
		countyFips: jurisdiction.fips,
		adapterVersion: PARCEL_ADAPTER_VERSION,
		retrievedOn,
		sources,
		parcel: {
			parcelKey: `${jurisdiction.fips}:${resolvedParcelId}`,
			countyFips: jurisdiction.fips,
			parcelId: resolvedParcelId,
			...(geoId && { geoId }),
			...(situsAddress && { situsAddress }),
			...(rollStatus && { rollStatus }),
			facts,
			...(taxSummary && { taxSummary }),
		},
	});
}

export type ParcelProjectionResult =
	| {
			ok: true;
			operation: Extract<PresentationEdit, { op: "setSourcedFact" }>;
	  }
	| {
			ok: false;
			code:
				| "parcel_not_matched"
				| "version_conflict"
				| "candidate_not_found"
				| "stale_candidate_identity";
			latestRevision?: number;
	  };

export function projectParcelOntoCandidate(
	presentation: Presentation,
	currentRevision: number,
	lookup: ParcelLookupResult,
	options: { includeOwnerOfRecord: boolean },
): ParcelProjectionResult {
	if (lookup.status !== "matched") {
		return { ok: false, code: "parcel_not_matched" };
	}
	if (currentRevision !== lookup.baseRevision) {
		return {
			ok: false,
			code: "version_conflict",
			latestRevision: currentRevision,
		};
	}
	const candidate = presentation.candidates[lookup.candidateId];
	if (!candidate) {
		return { ok: false, code: "candidate_not_found" };
	}
	const currentKey = candidateIdentityKey(
		candidate.id,
		candidate.identity,
		candidate.offering,
	);
	if (currentKey !== lookup.identityKey) {
		return { ok: false, code: "stale_candidate_identity" };
	}
	const facts = mergeParcelFacts(candidate.facts, lookup.parcel.facts, options);
	return {
		ok: true,
		operation: {
			op: "setSourcedFact",
			candidateId: candidate.id,
			facts,
		},
	};
}
