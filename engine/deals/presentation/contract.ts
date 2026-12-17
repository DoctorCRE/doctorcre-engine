import type {
	Candidate,
	CandidateBatch,
	CandidateInput,
	Presentation,
	PresentationEdit,
} from "../../../shared/presentation.ts";
import { Refusal } from "../../answer.ts";
import { SaveRefusal } from "../../save.ts";

export function invalidPresentation(field: string): never {
	throw new SaveRefusal(
		new Refusal(422, "invalid_field_value", { fields: [field] }),
	);
}

function sourceRow({ source, identity, offering }: CandidateInput) {
	switch (source.kind) {
		case "listing":
			return JSON.stringify([
				source.kind,
				source.digest,
				source.page,
				source.anchor,
			]);
		case "research":
			return JSON.stringify([
				source.kind,
				source.provider,
				source.dataset,
				source.recordKey,
				identity.address,
				identity.suite?.toLowerCase(),
				offering,
			]);
		case "partner":
			return JSON.stringify([source.kind, source.rowKey]);
	}
}

export function stageBatch(
	draft: Presentation,
	batch: CandidateBatch,
): Presentation {
	const rows = new Set(Object.values(draft.candidates).map(sourceRow));
	for (const input of batch.candidates) {
		const row = sourceRow(input);
		if (input.media.some(({ approval }) => approval !== "held"))
			invalidPresentation("media");
		if (rows.has(row)) continue;
		rows.add(row);
		const id = crypto.randomUUID();
		draft.candidates[id] = { ...input, id };
		draft.websiteOrder.push(id);
	}
	return draft;
}

function reorder<T>(
	current: readonly T[],
	ids: readonly string[],
	key: (value: T) => string,
) {
	const byId = new Map(current.map((value) => [key(value), value]));
	if (ids.length !== byId.size) invalidPresentation("order");
	return ids.map((id) => {
		const value = byId.get(id);
		if (value === undefined) invalidPresentation("order");
		return value;
	});
}

function editCandidate(
	draft: Presentation,
	candidate: Candidate,
	operation: Extract<PresentationEdit, { candidateId: string }>,
) {
	switch (operation.op) {
		case "dropCandidate":
			delete draft.candidates[candidate.id];
			draft.websiteOrder = draft.websiteOrder.filter(
				(id) => id !== candidate.id,
			);
			if (draft.tour)
				draft.tour.stops = draft.tour.stops.filter(
					({ candidateId }) => candidateId !== candidate.id,
				);
			break;
		case "setCandidateIdentity":
			candidate.identity = operation.identity;
			candidate.offering = operation.offering;
			break;
		case "setSourcedFact":
			Object.assign(candidate.facts, operation.facts);
			break;
		case "setWebsiteNote":
			if (operation.note === null) delete candidate.websiteNote;
			else candidate.websiteNote = operation.note;
			break;
		case "setMediaApproval": {
			const asset = candidate.media.find(
				({ cropId }) => cropId === operation.cropId,
			);
			if (!asset) invalidPresentation("media");
			asset.approval = operation.approval;
			break;
		}
	}
}

export function applyEdits(
	draft: Presentation,
	operations: readonly PresentationEdit[],
): Presentation {
	for (const operation of operations) {
		switch (operation.op) {
			case "setTour":
				draft.tour = operation.tour;
				break;
			case "setWebsiteOrder":
				draft.websiteOrder = reorder(
					draft.websiteOrder,
					operation.candidateIds,
					(id) => id,
				);
				break;
			case "setTourOrder":
				if (!draft.tour) invalidPresentation("tour");
				draft.tour.stops = reorder(
					draft.tour.stops,
					operation.stopIds,
					({ id }) => id,
				);
				break;
			default: {
				const candidate = draft.candidates[operation.candidateId];
				if (!candidate) invalidPresentation("candidateId");
				editCandidate(draft, candidate, operation);
			}
		}
	}
	return draft;
}
