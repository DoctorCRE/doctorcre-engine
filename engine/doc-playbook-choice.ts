import { z } from "zod";
import { isUuid } from "./uuid.ts";

// The partner names one of several tied playbooks in the turn's context.
// Only the partner's request can set it, never a tool call.
export const playbookChoice = z.strictObject({
	item_id: z
		.string()
		.refine(isUuid)
		.transform((id) => id.toLowerCase()),
	version: z.int().positive(),
});

export const playbookChoiceField = {
	playbook_choice: playbookChoice.optional(),
};
