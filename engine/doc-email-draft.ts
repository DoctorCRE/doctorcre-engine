import type { Transaction } from "kysely";
import { z } from "zod";
import type { DB } from "./next-database.d.ts";
import { ACTING_USER } from "./next-save.ts";
import { isStoredText } from "./request-shape.ts";
import { isUuid } from "./uuid.ts";

export const uuid = z
	.string()
	.refine(isUuid)
	.transform((value) => value.toLowerCase());
export const targetRef = z.object({
	kind: z.enum(["deal", "lead", "vendor"]),
	id: uuid,
});
const address = z
	.string()
	.regex(
		/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]*[a-z]$/,
	);
const text = z
	.string()
	.refine((value) => isStoredText(value) && value.isWellFormed());
export const docEmailValues = z.strictObject({
	recipients: z
		.array(address)
		.min(1)
		.max(50)
		.refine((list) => new Set(list).size === list.length),
	subject: text.refine((value) => [...value].length <= 998),
	body: text,
});

export async function createDocEmailDraft(
	tx: Transaction<DB>,
	turn: { id: string; conversation_id: string },
	target: z.infer<typeof targetRef>,
	fields: z.infer<typeof docEmailValues> & {
		document_ids?: string[] | undefined;
	},
	planLineKey?: string,
) {
	await tx
		.insertInto("doc_email_draft")
		.values({
			id: turn.id,
			owner_user_id: ACTING_USER,
			conversation_id: turn.conversation_id,
			target_kind: target.kind,
			target_id: target.id,
			...fields,
			...(planLineKey && { plan_line_key: planLineKey }),
		})
		.execute();
}
