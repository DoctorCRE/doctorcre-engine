import type { z } from "zod";
import type { Presentation } from "../../../shared/presentation.ts";
import {
	type approvedBrandSchema,
	projectWebsitePresentation,
	type ReleaseProjection,
	releaseProjectionSchema,
} from "../../../shared/presentation-release.ts";
import { invalidPresentation } from "./contract.ts";

type Brand = z.infer<typeof approvedBrandSchema>;
type Projected = ReturnType<typeof projectWebsitePresentation>;
export type WebsiteProjection = Extract<ReleaseProjection, { kind: "website" }>;
export type TourProjection = Extract<ReleaseProjection, { kind: "tour" }>;

const templateVersion = 1;

export const presentationCropKey = (deal: string, sha256: string) =>
	`presentations/${deal}/crops/${sha256}`;

function release(
	candidates: Projected["candidates"],
	brand: Brand,
	crops: ReadonlyMap<string, string>,
) {
	const ids = new Set(
		candidates.flatMap(({ media }) => media.map(({ cropId }) => cropId)),
	);
	return {
		schemaVersion: 1 as const,
		templateVersion,
		brand,
		assets: [...ids].map((id) => {
			const sha256 = crops.get(id);
			if (!sha256) invalidPresentation("media");
			return { id, sha256 };
		}),
	};
}

export function websiteProjection(
	presentation: Presentation,
	brand: Brand,
	crops: ReadonlyMap<string, string>,
): WebsiteProjection {
	const website = projectWebsitePresentation(presentation);
	return {
		kind: "website",
		...release(website.candidates, brand, crops),
		...website,
	};
}

// The shared projector keeps only website-approved media, so tour-approved media is relabelled before projecting.
export function tourCandidates(presentation: Presentation) {
	const ids = [
		...new Set(presentation.tour?.stops.map(({ candidateId }) => candidateId)),
	];
	const candidates = Object.fromEntries(
		ids.flatMap((id) => {
			const candidate = presentation.candidates[id];
			if (!candidate) return [];
			const { websiteNote: _note, ...rest } = candidate;
			const media = candidate.media.map((item) => ({
				...item,
				approval:
					item.approval === "tour" || item.approval === "both"
						? ("both" as const)
						: ("held" as const),
			}));
			return [[id, { ...rest, media }]];
		}),
	);
	return projectWebsitePresentation({
		...presentation,
		candidates,
		websiteOrder: ids,
	}).candidates;
}

export function tourProjection(
	candidates: Projected["candidates"],
	brand: Brand,
	crops: ReadonlyMap<string, string>,
	itineraryId: string,
	pdf: string,
): TourProjection {
	return {
		kind: "tour",
		...release(candidates, brand, crops),
		itineraryId,
		candidates,
		pdf,
	};
}

export function releaseAsset(projection: unknown, cropId: string | undefined) {
	return releaseProjectionSchema
		.parse(projection)
		.assets.find(({ id }) => id === cropId);
}

export function clientPresentation(
	projection: unknown,
	releaseId: string,
	href: (cropId: string) => string,
) {
	const { brand, templateVersion, candidates } =
		releaseProjectionSchema.parse(projection);
	return {
		release_id: releaseId,
		template_version: templateVersion,
		brand,
		candidates: candidates.map((candidate) => ({
			...candidate,
			media: candidate.media.map((item) => ({
				...item,
				href: href(item.cropId),
			})),
		})),
	};
}
