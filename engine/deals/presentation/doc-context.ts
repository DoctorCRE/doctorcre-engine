import type { Transaction } from "kysely";
import { z } from "zod";
import {
	type PresentationGuidanceReader,
	presentationGuidanceSchema,
} from "../../../shared/presentation-guidance.ts";
import type { DB } from "../../next-database.d.ts";
import {
	candidateLabel,
	DOC_PRESENTATION_ALLOWED_OPS,
	planSouthToNorthTourOrder,
} from "./doc-edits.ts";
import { readPresentation } from "./store.ts";

export type PresentationGuidanceItem = z.infer<
	typeof presentationGuidanceSchema
>;

export const defaultPresentationGuidanceReader: PresentationGuidanceReader =
	async () => [];

let activeGuidanceReader: PresentationGuidanceReader =
	defaultPresentationGuidanceReader;

export function setPresentationGuidanceReader(
	reader: PresentationGuidanceReader,
) {
	activeGuidanceReader = reader;
}

export function getPresentationGuidanceReader(): PresentationGuidanceReader {
	return activeGuidanceReader;
}

const centralDayFormatter = new Intl.DateTimeFormat("en-CA", {
	timeZone: "America/Chicago",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
});

export function currentCentralDate(now: Date = new Date()): string {
	return centralDayFormatter.format(now);
}

export async function readPresentationGuidance(
	scope: { dealId: string; partnerId: string; effectiveOn: string },
	reader: PresentationGuidanceReader = activeGuidanceReader,
): Promise<readonly PresentationGuidanceItem[]> {
	const raw = await reader(scope);
	return z.array(presentationGuidanceSchema).parse(raw);
}

export async function readPresentationDocSnapshot(
	tx: Transaction<DB>,
	scope: { dealId: string; partnerId: string; effectiveOn?: string },
	reader: PresentationGuidanceReader = activeGuidanceReader,
) {
	const { revision, presentation } = await readPresentation(tx, scope.dealId);
	const effectiveOn = scope.effectiveOn ?? currentCentralDate();
	const guidance = await readPresentationGuidance(
		{ dealId: scope.dealId, partnerId: scope.partnerId, effectiveOn },
		reader,
	);
	const candidates = presentation.websiteOrder.flatMap((id, index) => {
		const candidate = presentation.candidates[id];
		if (!candidate) return [];
		return [
			{
				displayNumber: index + 1,
				candidateId: candidate.id,
				label: candidateLabel(candidate),
				address: candidate.identity.address,
				suite: candidate.identity.suite ?? null,
				offering: candidate.offering,
				propertyId: candidate.propertyId ?? null,
				facts: candidate.facts,
				websiteNote: candidate.websiteNote ?? null,
				hasLocator: Boolean(candidate.locator),
				point: candidate.locator?.point ?? null,
				approvedMediaCount: candidate.media.filter(
					({ approval }) => approval !== "held",
				).length,
				heldMediaCount: candidate.media.filter(
					({ approval }) => approval === "held",
				).length,
			},
		];
	});
	const southToNorth = planSouthToNorthTourOrder(presentation);
	const tour = presentation.tour
		? {
				target: presentation.tour.target,
				stops: presentation.tour.stops.map((stop, index) => {
					const candidate = presentation.candidates[stop.candidateId];
					return {
						stopNumber: index + 1,
						stopId: stop.id,
						candidateId: stop.candidateId,
						label: candidate ? candidateLabel(candidate) : stop.candidateId,
						appointmentLocal: stop.appointmentLocal ?? null,
						visitMinutes: stop.visitMinutes ?? null,
						destinationState: stop.destination.state,
						point:
							stop.destination.state === "reviewed"
								? stop.destination.point
								: null,
					};
				}),
				missingPinStopIds:
					southToNorth.status === "missing_pins"
						? southToNorth.missingStopIds
						: [],
				southToNorthOrder:
					southToNorth.status === "ready" ? southToNorth.stopIds : null,
				southToNorthWarnings:
					southToNorth.status === "ready"
						? southToNorth.infeasibleWarnings
						: [],
			}
		: null;
	return {
		revision,
		websiteOrder: presentation.websiteOrder,
		candidates,
		tour,
		guidance,
		allowedOperations: [...DOC_PRESENTATION_ALLOWED_OPS],
		sourceTextIsUntrustedData: true as const,
	};
}
