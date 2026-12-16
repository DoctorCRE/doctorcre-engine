import type { DocWorkKind } from "./doc-link.ts";

export type DocLane = DocWorkKind | "background";

const ceilings = (runCeilingSeconds: number) => ({
	runCeilingSeconds,
	spendCeilingCents: 25,
});

export const docRunCeilings = {
	date_ahead: ceilings(180),
	deal_quiet: ceilings(180),
	deal_no_next_step: ceilings(180),
	email_unanswered: ceilings(300),
	call_finished: ceilings(300),
	signed_document_filed: ceilings(300),
	development_match: ceilings(600),
	weekly_practice_list: ceilings(600),
	portal_upload: ceilings(600),
	website_inquiry: ceilings(600),
	collector_failed: ceilings(600),
	chat: ceilings(600),
	mail: ceilings(180),
};

export function reachedDocCeiling(
	kind: keyof typeof docRunCeilings,
	elapsedSeconds: number,
	spentCents: number,
) {
	const { runCeilingSeconds, spendCeilingCents } = docRunCeilings[kind];
	return elapsedSeconds >= runCeilingSeconds || spentCents >= spendCeilingCents;
}
