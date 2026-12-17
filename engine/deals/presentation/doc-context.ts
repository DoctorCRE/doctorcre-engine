import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	type PresentationGuidanceReader,
	presentationGuidanceSchema,
} from "../../../shared/presentation-guidance.ts";
import {
	presentationGuidanceReader,
	readLivePresentationGuidance,
} from "../../knowledge/presentation.ts";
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

// Reads approved, effective, unexpired presentation guidance inside an open partner transaction without clobbering its stamped viewer.
function presentationGuidanceTxReader(
	tx: Transaction<DB>,
): PresentationGuidanceReader {
	return async (scope) => {
		const {
			rows: [prior],
		} = await sql<{ userId: string | null }>`
			select current_setting('engine.user_id', true) as "userId"
		`.execute(tx);
		try {
			return await readLivePresentationGuidance(tx, scope);
		} finally {
			await sql`select set_config('engine.user_id', ${prior?.userId ?? ""}, true)`.execute(
				tx,
			);
		}
	};
}

export function resolvePresentationGuidanceReader(
	source?: Transaction<DB> | string,
	explicit?: PresentationGuidanceReader,
): PresentationGuidanceReader {
	if (explicit) return explicit;
	if (activeGuidanceReader !== defaultPresentationGuidanceReader)
		return activeGuidanceReader;
	if (typeof source === "string") return presentationGuidanceReader(source);
	if (source) return presentationGuidanceTxReader(source);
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
	reader?: PresentationGuidanceReader,
) {
	const { revision, presentation } = await readPresentation(tx, scope.dealId);
	const effectiveOn = scope.effectiveOn ?? currentCentralDate();
	const guidance = await readPresentationGuidance(
		{ dealId: scope.dealId, partnerId: scope.partnerId, effectiveOn },
		resolvePresentationGuidanceReader(tx, reader),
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
