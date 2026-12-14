import { type DocumentKind, documentKinds } from "./document-intake.ts";

const requestStates = ["requested", "in_review", "accepted"] as const;
type RequestState = (typeof requestStates)[number];

export const chases = ["active", "paused", "done"] as const;
export type Chase = (typeof chases)[number];

/** A received file pauses the chase until review; a returned file restarts it. */
const requestChase: Record<RequestState, Chase> = {
	requested: "active",
	in_review: "paused",
	accepted: "done",
};

export function chaseFor(state: string): Chase | null {
	const known = requestStates.find((candidate) => candidate === state);
	return known ? requestChase[known] : null;
}

/** A confirmed file waits as "other" until a partner files it under one of these kinds. */
type FilingKind = Exclude<DocumentKind, "other">;
type KindEntry = (typeof documentKinds)[number];
export const filingKinds = documentKinds.filter(
	(entry): entry is Exclude<KindEntry, readonly ["other", string]> =>
		entry[0] !== "other",
);

export const isFilingKind = (value: unknown): value is FilingKind =>
	filingKinds.some(([slug]) => slug === value);

/** The kind a confirmed file was filed as, or null while it still waits as "other". */
export const filedAs = (kind: string | null) =>
	kind === "other" ? null : kind;
