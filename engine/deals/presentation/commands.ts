import {
	type CandidateBatch,
	type PresentationCommand,
	type PresentationEdit,
	presentationCommandSchema,
	presentationSaveSchema,
} from "../../../shared/presentation.ts";
import { Refusal } from "../../answer.ts";
import { lockWebsiteDeal } from "../../client-portal/websites.ts";
import { ACTING_USER, runNextSave } from "../../next-save.ts";
import { SaveRefusal } from "../../save.ts";
import { applyEdits, invalidPresentation, stageBatch } from "./contract.ts";
import {
	readPresentation,
	validateCandidates,
	validatePresentation,
} from "./store.ts";

type SaveScope = { database: string; user: string; deal: string };

export function stageCandidates(
	scope: SaveScope,
	baseRevision: number,
	idempotencyKey: string,
	batch: CandidateBatch,
) {
	return savePresentation(scope, {
		command: "stageCandidates",
		baseRevision,
		idempotencyKey,
		batch,
	});
}

export function applyPresentationEdits(
	scope: SaveScope,
	baseRevision: number,
	idempotencyKey: string,
	operations: PresentationEdit[],
) {
	return savePresentation(scope, {
		command: "applyPresentationEdits",
		baseRevision,
		idempotencyKey,
		operations,
	});
}

async function savePresentation(
	{ database, user, deal }: SaveScope,
	input: PresentationCommand,
) {
	const parsed = presentationCommandSchema.safeParse(input);
	if (!parsed.success) invalidPresentation("presentation");
	const command = parsed.data;
	const { baseRevision, idempotencyKey } = command;
	const answer = await runNextSave(
		database,
		{
			stamp: { user },
			verb: command.command,
			args: { idempotency_key: idempotencyKey, deal, ...command },
			partnerReceipt: true,
		},
		async (tx) => {
			if (!(await lockWebsiteDeal(tx, deal)))
				throw new SaveRefusal(new Refusal(404, "not_found"));
			const draft = await readPresentation(tx, deal);
			if (draft.revision !== baseRevision) {
				throw new SaveRefusal(
					new Refusal(409, "version_conflict", {
						latestRevision: draft.revision,
					}),
				);
			}
			if (command.command === "stageCandidates")
				await validateCandidates(tx, deal, command.batch.candidates);
			const presentation =
				command.command === "stageCandidates"
					? stageBatch(draft.presentation, command.batch)
					: applyEdits(draft.presentation, command.operations);
			await validatePresentation(tx, deal, presentation);
			const revision = baseRevision + 1;
			await tx
				.insertInto("deal_presentation_revision")
				.values({
					deal_id: deal,
					revision,
					presentation,
					saved_by: ACTING_USER,
				})
				.execute();
			return { revision, presentation };
		},
	);
	return presentationSaveSchema.parse(answer);
}
