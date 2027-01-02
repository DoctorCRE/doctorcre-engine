export const replacedDraftReason =
	"Replaced by a newer reply draft in this conversation";
export const answeredDraftReason =
	"Replaced by a partner reply in this conversation";

// The engine writes these itself, so they never count as a partner's decision.
export const systemDraftReasons: readonly string[] = [
	replacedDraftReason,
	answeredDraftReason,
];
