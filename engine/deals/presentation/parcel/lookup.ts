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

type CountyLookupOutcome = {
	sources: ParcelSourceStatus[];
	travisFacts: ListingFacts;
	rollStatus?: RollStatus | undefined;
	travisGeoId?: string | undefined;
	travisSitus?: string | undefined;
	travisMatched: boolean;
	travisUnavailable: boolean;
	taxSummary?: ParcelTaxSummary | undefined;
	zoningFact: Fact<string[]>;
};

async function lookupCountySources(
	jurisdiction: NonNullable<ReturnType<typeof resolveJurisdiction>>,
	resolvedParcelId: string,
	geometry: Parameters<typeof queryAustinZoning>[0]["geometry"],
	retrievedOn: string,
	options: ParcelLookupOptions,
): Promise<CountyLookupOutcome> {
	if (jurisdiction.directAppraisal !== "travis_cad") {
		return {
			sources: [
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
			],
			travisFacts: {},
			travisMatched: false,
			travisUnavailable: false,
			zoningFact: { state: "unknown", reason: "unavailable" },
		};
	}

	const shared = {
		...(options.fetchImpl && { fetchImpl: options.fetchImpl }),
		retrievedOn,
		...(options.timeoutMs !== undefined && { timeoutMs: options.timeoutMs }),
	};
	const [appraisal, tax, zoning] = await Promise.all([
		queryTravisAppraisal(
			{ countyFips: jurisdiction.fips, accountId: resolvedParcelId },
			{ ...shared, baseUrl: options.travisAppraisalBaseUrl },
		),
		queryTravisTax(
			{ countyFips: jurisdiction.fips, accountId: resolvedParcelId },
			{ ...shared, baseUrl: options.travisTaxBaseUrl },
		),
		queryAustinZoning(
			{ countyFips: jurisdiction.fips, parcelId: resolvedParcelId, geometry },
			{ ...shared, endpointUrl: options.austinZoningUrl },
		),
	]);
	return {
		sources: [appraisal.source, tax.source, zoning.source],
		travisFacts: appraisal.status === "matched" ? appraisal.facts : {},
		rollStatus:
			appraisal.status === "matched" ? appraisal.rollStatus : undefined,
		travisGeoId: appraisal.status === "matched" ? appraisal.geoId : undefined,
		travisSitus:
			appraisal.status === "matched" ? appraisal.situsAddress : undefined,
		travisMatched: appraisal.status === "matched",
		travisUnavailable: appraisal.status === "unavailable",
		taxSummary: tax.status === "matched" ? tax.taxSummary : undefined,
		zoningFact:
			zoning.status === "matched"
				? zoning.zoning
				: { state: "unknown", reason: "unavailable" },
	};
}

function combineLookupFacts(
	travisFacts: ListingFacts,
	stratFacts: ListingFacts,
	travisMatched: boolean,
	zoningFact: Fact<string[]>,
): ListingFacts {
	const appraisalUnknown = travisMatched ? "not_reported" : "unavailable";
	return {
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
}

type LookupBase = {
	candidateId: string;
	baseRevision: number;
	identityKey: string;
	adapterVersion: string;
	retrievedOn: string;
};

function resolveMatchedOutcome(
	base: LookupBase,
	countyFips: string,
	resolvedParcelId: string,
	stratmap: Awaited<ReturnType<typeof queryStratMap>>,
	county: CountyLookupOutcome,
	sources: ParcelSourceStatus[],
): ParcelLookupResult {
	if (stratmap.status !== "matched" && !county.travisMatched) {
		const isUnavailable =
			stratmap.status === "unavailable" || county.travisUnavailable;
		return parcelLookupResultSchema.parse({
			...base,
			status: isUnavailable ? "unavailable" : "no_match",
			countyFips,
			sources,
			reason: isUnavailable
				? "Public parcel sources are currently unavailable"
				: "No matching parcel record found for the supplied account",
		});
	}

	const matchedStratmap = stratmap.status === "matched" ? stratmap : undefined;
	const facts = combineLookupFacts(
		county.travisFacts,
		matchedStratmap?.facts ?? {},
		county.travisMatched,
		county.zoningFact,
	);
	const geoId = county.travisGeoId ?? matchedStratmap?.geoId;
	const situsAddress = county.travisSitus ?? matchedStratmap?.situsAddress;

	return parcelLookupResultSchema.parse({
		...base,
		status: "matched",
		countyFips,
		sources,
		parcel: {
			parcelKey: `${countyFips}:${resolvedParcelId}`,
			countyFips,
			parcelId: resolvedParcelId,
			...(geoId && { geoId }),
			...(situsAddress && { situsAddress }),
			...(county.rollStatus && { rollStatus: county.rollStatus }),
			facts,
			...(county.taxSummary && { taxSummary: county.taxSummary }),
		},
	});
}

export async function lookupCandidateParcel(
	rawInput: ParcelLookupRequest,
	options: ParcelLookupOptions = {},
): Promise<ParcelLookupResult> {
	const input = parcelLookupRequestSchema.parse(rawInput);
	const retrievedOn = options.retrievedOn ?? todayIsoDate();
	const base: LookupBase = {
		candidateId: input.candidateId,
		baseRevision: input.baseRevision,
		identityKey: candidateIdentityKey(
			input.candidateId,
			input.identity,
			input.offering,
		),
		adapterVersion: PARCEL_ADAPTER_VERSION,
		retrievedOn,
	};
	const jurisdiction = resolveJurisdiction(input.countyFips);
	if (!jurisdiction) {
		return parcelLookupResultSchema.parse({
			...base,
			status: "unsupported",
			countyFips: input.countyFips ?? null,
			sources: [],
			reason: input.countyFips
				? `County FIPS ${input.countyFips} is not supported for public parcel lookup`
				: "Verified county FIPS is required; city name and sales territory cannot select county",
		});
	}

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
	const sources: ParcelSourceStatus[] = [stratmap.source];

	if (stratmap.status === "ambiguous") {
		return parcelLookupResultSchema.parse({
			...base,
			status: "ambiguous",
			countyFips: jurisdiction.fips,
			sources,
			matches: stratmap.matches,
		});
	}

	const resolvedParcelId =
		stratmap.status === "matched" ? stratmap.parcelId : input.parcelId;
	if (!resolvedParcelId) {
		return parcelLookupResultSchema.parse({
			...base,
			status: stratmap.status === "unavailable" ? "unavailable" : "no_match",
			countyFips: jurisdiction.fips,
			sources,
			reason:
				stratmap.status === "matched"
					? "No matching parcel found"
					: stratmap.reason,
		});
	}

	const county = await lookupCountySources(
		jurisdiction,
		resolvedParcelId,
		stratmap.status === "matched" ? stratmap.geometry : undefined,
		retrievedOn,
		options,
	);
	sources.push(...county.sources);
	return resolveMatchedOutcome(
		base,
		jurisdiction.fips,
		resolvedParcelId,
		stratmap,
		county,
		sources,
	);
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
