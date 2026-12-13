import { z } from "zod";

export const watchChoice = z.object({
	kind: z.enum(["meeting", "thread", "lease"]),
	key: z.string(),
	title: z.string(),
	source: z.string(),
	scope: z.array(z.string()),
	href: z.string().regex(/^\/(?:deals|clients|doc-chats|calendar)\?/),
});
export type WatchChoice = z.infer<typeof watchChoice>;
const watchState = z.enum([
	"ready",
	"outcome",
	"waiting",
	"verify",
	"withdrawn",
	"unavailable",
	"paused",
	"ended",
]);
export const watchItem = z.object({
	id: z.guid(),
	version: z.number(),
	state: watchState,
	choice: watchChoice.nullable(),
	summary: z.string(),
	draft: z.string().nullable(),
	note: z.string().nullable(),
	stale: z.boolean(),
	checked: z.string().nullable(),
	snoozed: z.string().nullable(),
	docOnly: z.boolean(),
	history: z.array(z.object({ at: z.string(), state: watchState })),
});
export type WatchItem = z.infer<typeof watchItem>;
