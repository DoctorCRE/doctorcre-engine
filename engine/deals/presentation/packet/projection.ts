import { createHash } from "node:crypto";
import type {
	Candidate,
	EvidenceRef,
	Fact,
	Presentation,
} from "../../../../shared/presentation-wire.ts";
import type { TourItineraryProjection } from "../../../../shared/tours.ts";
import {
	type FrozenTourPacketProjection,
	PACKET_TEMPLATE_VERSION,
	type PacketAssetEntry,
	type PacketBasemap,
	type PacketBrand,
	type PacketCitation,
	type PacketFacts,
	type PacketFontFace,
	type PacketImageAsset,
	type PacketStop,
	type PacketStopMedia,
	validatePacketBrand,
	validatePacketFontFace,
} from "./model.ts";

const UNKNOWN_LABELS = {
	not_reported: "Not reported",
	unavailable: "Unavailable",
	unconfirmed: "Unconfirmed",
} as const;

const BASIS_LABELS = {
	base: "Base rent",
	all_in: "All-in",
	nnn: "NNN",
	cam: "CAM",
} as const;

const OFFERING_LABELS: Record<Candidate["offering"], string> = {
	sale: "For sale",
	lease: "For lease",
	sale_and_lease: "For sale or lease",
};

const ROUTE_STATUS_LABELS: Record<
	TourItineraryProjection["route_status"],
	string
> = {
	road: "Driving route",
	manual: "Manual travel times",
	provider_unavailable: "Road route unavailable",
	missing_coordinates: "Missing stop coordinates",
	reordered: "Reordered — refresh route",
	none: "Single stop",
};

const shortDayFormatter = new Intl.DateTimeFormat("en-US", {
	month: "short",
	day: "numeric",
	year: "numeric",
	timeZone: "UTC",
});

const longDayFormatter = new Intl.DateTimeFormat("en-US", {
	dateStyle: "long",
	timeZone: "UTC",
});

const numberFormatter = new Intl.NumberFormat("en-US", {
	maximumFractionDigits: 2,
});

function formatDollars(amount: number): string {
	return amount.toLocaleString("en-US", {
		style: "currency",
		currency: "USD",
		minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
		maximumFractionDigits: 2,
	});
}

function formatArea(value: { amount: number; unit: "sq_ft" | "acre" }): string {
	const unit =
		value.unit === "sq_ft" ? "SF" : value.amount === 1 ? "acre" : "acres";
	return `${numberFormatter.format(value.amount)} ${unit}`;
}

function formatAllowance(value: {
	amount: number;
	unit: "USD" | "USD_per_sq_ft";
}): string {
	return `${formatDollars(value.amount)}${value.unit === "USD_per_sq_ft" ? " / SF" : ""}`;
}

function formatAssessed(value: { amount: number; taxYear: number }): string {
	return `${formatDollars(value.amount)} · ${value.taxYear} tax year`;
}

type RateValue = Extract<
	NonNullable<PacketFacts["leaseRate"]>,
	{ state: "sourced" }
>["value"];

function formatRate(value: RateValue): string {
	const amount =
		typeof value.amount === "number"
			? formatDollars(value.amount)
			: value.amount.map(formatDollars).join("–");
	return `${amount}${value.unit === "USD_per_sq_ft" ? " / SF" : ""} / ${value.period} · ${BASIS_LABELS[value.basis]}`;
}

export function formatPacketDate(day: string): string {
	const parsed = new Date(`${day}T12:00:00Z`);
	return Number.isFinite(parsed.getTime())
		? longDayFormatter.format(parsed)
		: day;
}

export function formatPacketClock(localTime: string | null): string | null {
	const match = /^(\d{2}):(\d{2})$/.exec(localTime ?? "");
	if (!match) return null;
	const hour = Number(match[1]);
	return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? "AM" : "PM"}`;
}

export function formatPacketTimeZone(zone: string): string | null {
	if (!zone || zone === "America/Chicago") return null;
	return zone.replaceAll("_", " ");
}

export function formatPacketOffering(offering: Candidate["offering"]): string {
	return OFFERING_LABELS[offering];
}

export function formatPacketRouteStatus(
	status: TourItineraryProjection["route_status"],
): string {
	return ROUTE_STATUS_LABELS[status];
}

function formatPacketCitation(citation: PacketCitation): string {
	const formattedDate = citation.reportDate
		? shortDayFormatter.format(new Date(`${citation.reportDate}T00:00:00Z`))
		: undefined;
	return [
		citation.provider,
		formattedDate,
		citation.page ? `Page ${citation.page}` : undefined,
	]
		.filter(Boolean)
		.join(" · ");
}

function projectCitation(evidence: EvidenceRef): PacketCitation {
	switch (evidence.kind) {
		case "listing":
			return {
				provider: evidence.provider,
				...(evidence.reportDate ? { reportDate: evidence.reportDate } : {}),
				page: evidence.page,
			};
		case "research":
			return {
				provider: evidence.provider,
				...(evidence.asOf ? { reportDate: evidence.asOf } : {}),
			};
		case "partner":
			return { provider: "Broker" };
	}
}

function projectFact<T>(fact: Fact<T>): Fact<T, PacketCitation> {
	const mapSourced = ({
		value,
		evidence,
	}: Extract<Fact<T>, { state: "sourced" }>) => {
		const [first, ...rest] = evidence.map(projectCitation);
		if (!first) {
			throw new Error("Sourced fact missing evidence");
		}
		return {
			state: "sourced" as const,
			value,
			evidence: [first, ...rest] as [PacketCitation, ...PacketCitation[]],
		};
	};
	switch (fact.state) {
		case "sourced":
			return mapSourced(fact);
		case "conflict": {
			const [first, second, ...rest] = fact.choices.map(mapSourced);
			if (!first || !second) {
				throw new Error("Conflict fact requires at least two choices");
			}
			return {
				state: "conflict",
				choices: [first, second, ...rest],
			};
		}
		case "unknown":
			return { state: "unknown", reason: fact.reason };
	}
}

function projectCandidateFacts(facts: Candidate["facts"]): PacketFacts {
	const result: PacketFacts = {};
	if (facts.buildingArea) result.buildingArea = projectFact(facts.buildingArea);
	if (facts.offeredArea) result.offeredArea = projectFact(facts.offeredArea);
	if (facts.leasedArea) result.leasedArea = projectFact(facts.leasedArea);
	if (facts.landArea) result.landArea = projectFact(facts.landArea);
	if (facts.salePrice) result.salePrice = projectFact(facts.salePrice);
	if (facts.leaseRate) result.leaseRate = projectFact(facts.leaseRate);
	if (facts.operatingExpenses)
		result.operatingExpenses = projectFact(facts.operatingExpenses);
	if (facts.tenantAllowance)
		result.tenantAllowance = projectFact(facts.tenantAllowance);
	if (facts.yearBuilt) result.yearBuilt = projectFact(facts.yearBuilt);
	if (facts.use) result.use = projectFact(facts.use);
	if (facts.parking) result.parking = projectFact(facts.parking);
	if (facts.availability) result.availability = projectFact(facts.availability);
	if (facts.parcelId) result.parcelId = projectFact(facts.parcelId);
	if (facts.ownerOfRecord)
		result.ownerOfRecord = projectFact(facts.ownerOfRecord);
	if (facts.assessedValue)
		result.assessedValue = projectFact(facts.assessedValue);
	if (facts.marketValue) result.marketValue = projectFact(facts.marketValue);
	if (facts.taxableValue) result.taxableValue = projectFact(facts.taxableValue);
	if (facts.landUse) result.landUse = projectFact(facts.landUse);
	if (facts.zoning) result.zoning = projectFact(facts.zoning);
	return result;
}

export type FormattedFactRow = {
	group: "Terms" | "Property" | "Public record";
	label: string;
	state: "sourced" | "conflict" | "unknown";
	displayValue: string;
	sources: readonly string[];
	choices?: readonly { value: string; sources: readonly string[] }[];
	weight: number;
};

type FactFieldDef = {
	group: FormattedFactRow["group"];
	label: string;
	offering?: "sale" | "lease";
	required?: boolean;
	read: (facts: PacketFacts) => FormattedFactRow | null;
};

function makeField<T>(
	group: FormattedFactRow["group"],
	label: string,
	select: (facts: PacketFacts) => Fact<T, PacketCitation> | undefined,
	format: (value: T) => string,
	options: { offering?: "sale" | "lease"; required?: boolean } = {},
): FactFieldDef {
	return {
		group,
		label,
		...(options.offering ? { offering: options.offering } : {}),
		...(options.required ? { required: options.required } : {}),
		read(facts) {
			const fact = select(facts);
			if (!fact) {
				if (!options.required) return null;
				return {
					group,
					label,
					state: "unknown",
					displayValue: UNKNOWN_LABELS.not_reported,
					sources: [],
					weight: 1,
				};
			}
			if (fact.state === "unknown") {
				return {
					group,
					label,
					state: "unknown",
					displayValue: UNKNOWN_LABELS[fact.reason],
					sources: [],
					weight: 1,
				};
			}
			if (fact.state === "sourced") {
				const value = format(fact.value);
				const sources = fact.evidence.map(formatPacketCitation);
				const weight =
					value.length > 48 || sources.join(" ").length > 70 ? 2 : 1;
				return {
					group,
					label,
					state: "sourced",
					displayValue: value,
					sources,
					weight,
				};
			}
			const choices = fact.choices.map((choice) => ({
				value: format(choice.value),
				sources: choice.evidence.map(formatPacketCitation),
			}));
			return {
				group,
				label,
				state: "conflict",
				displayValue: "Sources differ",
				sources: [],
				choices,
				weight: Math.max(2, choices.length + 1),
			};
		},
	};
}

const FACT_FIELDS: readonly FactFieldDef[] = [
	makeField(
		"Terms",
		"Sale price",
		(f) => f.salePrice,
		({ amount }) => formatDollars(amount),
		{
			offering: "sale",
			required: true,
		},
	),
	makeField("Terms", "Lease rate", (f) => f.leaseRate, formatRate, {
		offering: "lease",
		required: true,
	}),
	makeField("Terms", "Offered area", (f) => f.offeredArea, formatArea, {
		offering: "lease",
	}),
	makeField("Terms", "Leased area", (f) => f.leasedArea, formatArea, {
		offering: "lease",
	}),
	makeField(
		"Terms",
		"Operating expenses",
		(f) => f.operatingExpenses,
		formatRate,
		{
			offering: "lease",
		},
	),
	makeField(
		"Terms",
		"TI allowance",
		(f) => f.tenantAllowance,
		formatAllowance,
		{
			offering: "lease",
		},
	),
	makeField("Property", "Building area", (f) => f.buildingArea, formatArea),
	makeField("Property", "Land area", (f) => f.landArea, formatArea),
	makeField("Property", "Use", (f) => f.use, String),
	makeField("Property", "Year built", (f) => f.yearBuilt, String),
	makeField("Property", "Parking", (f) => f.parking, String),
	makeField("Property", "Availability", (f) => f.availability, String),
	makeField("Public record", "Parcel ID", (f) => f.parcelId, String),
	makeField("Public record", "Owner of record", (f) => f.ownerOfRecord, String),
	makeField("Public record", "Land use", (f) => f.landUse, String),
	makeField(
		"Public record",
		"Zoning",
		(f) => f.zoning,
		(zones) => zones.join(", "),
	),
	makeField(
		"Public record",
		"Assessed value",
		(f) => f.assessedValue,
		formatAssessed,
	),
	makeField(
		"Public record",
		"Market value",
		(f) => f.marketValue,
		formatAssessed,
	),
	makeField(
		"Public record",
		"Taxable value",
		(f) => f.taxableValue,
		formatAssessed,
	),
];

function offersKind(
	offering: Candidate["offering"],
	kind: "sale" | "lease",
): boolean {
	return offering === kind || offering === "sale_and_lease";
}

export function formatStopFactRows(
	stop: PacketStop,
): readonly FormattedFactRow[] {
	const rows: FormattedFactRow[] = [];
	for (const def of FACT_FIELDS) {
		if (def.offering && !offersKind(stop.offering, def.offering)) continue;
		const row = def.read(stop.facts);
		if (row) rows.push(row);
	}
	return rows;
}

export function formatStopHeadline(stop: PacketStop): string {
	const parts: string[] = [];
	if (offersKind(stop.offering, "sale") && stop.facts.salePrice) {
		const row = FACT_FIELDS[0]?.read(stop.facts);
		if (row) parts.push(row.displayValue);
	}
	if (offersKind(stop.offering, "lease") && stop.facts.leaseRate) {
		const row = FACT_FIELDS[1]?.read(stop.facts);
		if (row) parts.push(row.displayValue);
	}
	const areaFact = stop.facts.offeredArea ?? stop.facts.buildingArea;
	if (areaFact?.state === "sourced") {
		parts.push(formatArea(areaFact.value));
	}
	return parts.length > 0 ? parts.join(" · ") : OFFERING_LABELS[stop.offering];
}

function factCitations(
	fact: Fact<unknown, PacketCitation> | undefined,
): readonly PacketCitation[] {
	if (!fact || fact.state === "unknown") return [];
	const sourced = fact.state === "sourced" ? [fact] : fact.choices;
	return sourced.flatMap((entry) => entry.evidence);
}

function collectSources(stops: readonly PacketStop[]): readonly string[] {
	const labels = stops.flatMap((stop) =>
		Object.values(stop.facts).flatMap((fact) =>
			factCitations(fact).map(formatPacketCitation),
		),
	);
	return [...new Set(labels)];
}

function canonicalStringify(value: unknown): string {
	if (value === null || typeof value !== "object") {
		return JSON.stringify(value);
	}
	if (Array.isArray(value)) {
		return `[${value.map(canonicalStringify).join(",")}]`;
	}
	const entries = Object.entries(value)
		.filter(([, entry]) => entry !== undefined)
		.sort(([a], [b]) => a.localeCompare(b));
	return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalStringify(entry)}`).join(",")}}`;
}

export type BuildTourPacketProjectionInput = {
	presentation: Presentation;
	draftRevision: number;
	itinerary: TourItineraryProjection;
	brand: PacketBrand;
	title: string;
	generatedDate: string;
	assets: ReadonlyMap<string, PacketImageAsset>;
	basemap?: PacketBasemap | undefined;
	fonts?: readonly PacketFontFace[] | undefined;
};

function resolveStopMedia(
	candidate: Candidate,
	assets: ReadonlyMap<string, PacketImageAsset>,
	usedAssets: Map<string, PacketAssetEntry>,
): { photos: PacketStopMedia[]; floorPlans: PacketStopMedia[] } {
	const photos: PacketStopMedia[] = [];
	const floorPlans: PacketStopMedia[] = [];
	for (const item of candidate.media) {
		if (item.approval !== "tour" && item.approval !== "both") continue;
		const resolved = assets.get(item.cropId);
		if (!resolved) continue;
		usedAssets.set(resolved.id, {
			id: resolved.id,
			sha256: resolved.sha256,
			contentType: resolved.contentType,
			kind: item.kind,
		});
		const entry: PacketStopMedia = {
			cropId: resolved.id,
			kind: item.kind,
			sha256: resolved.sha256,
			dataUrl: resolved.dataUrl,
		};
		if (item.kind === "photo") photos.push(entry);
		else floorPlans.push(entry);
	}
	return { photos, floorPlans };
}

function buildPacketStop(
	stop: TourItineraryProjection["stops"][number],
	presentation: Presentation,
	assets: ReadonlyMap<string, PacketImageAsset>,
	usedAssets: Map<string, PacketAssetEntry>,
): PacketStop {
	const candidate = presentation.candidates[stop.candidate_id];
	if (!candidate) {
		throw new Error(
			`Itinerary stop ${stop.stop_id} references missing candidate ${stop.candidate_id}`,
		);
	}
	const { photos, floorPlans } = resolveStopMedia(
		candidate,
		assets,
		usedAssets,
	);
	return {
		position: stop.position,
		stopId: stop.stop_id,
		candidateId: stop.candidate_id,
		propertyId: stop.property_id,
		label: stop.label,
		address: stop.address,
		suite: stop.suite,
		offering: candidate.offering,
		appointmentLocal: stop.appointment_local,
		scheduledStartLocal: stop.scheduled_start_local,
		scheduledEndLocal: stop.scheduled_end_local,
		visitMinutes: stop.visit_minutes,
		opensAt: stop.opens_at,
		closesAt: stop.closes_at,
		accessNote: stop.access_note,
		destinationState: stop.destination_state,
		destinationPoint: stop.destination_point,
		directionsUrl: stop.directions_url,
		facts: projectCandidateFacts(candidate.facts),
		photos,
		floorPlans,
		hasApprovedPhoto: photos.length > 0,
	};
}

export function buildTourPacketProjection(
	input: BuildTourPacketProjectionInput,
): FrozenTourPacketProjection {
	const brand = validatePacketBrand(input.brand);
	const fonts = (input.fonts ?? []).map(validatePacketFontFace);
	const usedAssets = new Map<string, PacketAssetEntry>();

	if (brand.logoAssetId && brand.logoSha256 && brand.logoDataUrl) {
		const contentType = brand.logoDataUrl.startsWith("data:image/jpeg;")
			? "image/jpeg"
			: "image/png";
		usedAssets.set(brand.logoAssetId, {
			id: brand.logoAssetId,
			sha256: brand.logoSha256,
			contentType,
			kind: "logo",
		});
	}

	const stops = input.itinerary.stops.map((stop) =>
		buildPacketStop(stop, input.presentation, input.assets, usedAssets),
	);

	const basemapDataUrl = input.basemap?.dataUrl;
	const basemapSha256 =
		input.basemap?.sha256 ??
		(basemapDataUrl
			? createHash("sha256").update(basemapDataUrl).digest("hex")
			: undefined);
	const basemap: PacketBasemap = {
		kind: "tigerweb_transportation",
		attribution:
			input.basemap?.attribution ?? input.itinerary.map.basemap.attribution,
		...(basemapDataUrl ? { dataUrl: basemapDataUrl } : {}),
		...(basemapSha256 ? { sha256: basemapSha256 } : {}),
	};

	const assetList = [...usedAssets.values()].sort((a, b) =>
		a.id.localeCompare(b.id),
	);
	const sources = collectSources(stops);

	const digestPayload = {
		schemaVersion: 1,
		templateVersion: PACKET_TEMPLATE_VERSION,
		title: input.title,
		generatedDate: input.generatedDate,
		draftRevision: input.draftRevision,
		brand: {
			name: brand.name,
			disclosure: brand.disclosure,
			primaryColor: brand.primaryColor,
			accentColor: brand.accentColor,
			logoAssetId: brand.logoAssetId,
			logoSha256: brand.logoSha256,
		},
		itinerary: {
			date: input.itinerary.date,
			time_zone: input.itinerary.time_zone,
			buffer_minutes: input.itinerary.buffer_minutes,
			can_finalize: input.itinerary.can_finalize,
			issues: input.itinerary.issues,
			route_binding_key: input.itinerary.route_binding_key,
			route_status: input.itinerary.route_status,
			route_provider: input.itinerary.route_provider,
			route_retrieved_at: input.itinerary.route_retrieved_at,
			route_map_data_version: input.itinerary.route_map_data_version,
			legs: input.itinerary.legs,
			mapMode: input.itinerary.map.mode,
			bounds: input.itinerary.map.bounds,
			routeGeometry: input.itinerary.map.route_geometry,
		},
		stops: stops.map(({ photos, floorPlans, ...rest }) => ({
			...rest,
			photos: photos.map(({ cropId, sha256 }) => ({ cropId, sha256 })),
			floorPlans: floorPlans.map(({ cropId, sha256 }) => ({ cropId, sha256 })),
		})),
		basemap: {
			kind: basemap.kind,
			attribution: basemap.attribution,
			sha256: basemap.sha256,
		},
		assets: assetList,
		fonts: fonts.map(({ family, weight, style, format, sha256 }) => ({
			family,
			weight,
			style,
			format,
			sha256,
		})),
	};

	const contentDigest = createHash("sha256")
		.update(canonicalStringify(digestPayload))
		.digest("hex");

	return {
		schemaVersion: 1,
		templateVersion: PACKET_TEMPLATE_VERSION,
		title: input.title,
		generatedDate: input.generatedDate,
		draftRevision: input.draftRevision,
		brand,
		itinerary: input.itinerary,
		stops,
		basemap,
		assets: assetList,
		fonts,
		sources,
		contentDigest,
	};
}
