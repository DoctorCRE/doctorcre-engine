import type { DocWorkKind } from "./doc-link.ts";

export type DocLane = DocWorkKind | "background";

const ceilings = (runCeilingSeconds: number) => ({
	runCeilingSeconds,
	spendCeilingCents: 25,
});

export const docRunCeilings = {
	date_ahead: ceilings(1200),
	deal_quiet: ceilings(1200),
	deal_no_next_step: ceilings(1200),
	email_filed: ceilings(1200),
	email_unanswered: ceilings(1200),
	call_finished: ceilings(1200),
	signed_document_filed: ceilings(1200),
	development_match: ceilings(1200),
	weekly_practice_list: ceilings(1200),
	portal_upload: ceilings(1200),
	website_inquiry: ceilings(1200),
	collector_failed: ceilings(1200),
	weekly_call: ceilings(1200),
	weekly_update: ceilings(1200),
	deal_note_added: ceilings(1200),
	outreach_followup_draft: ceilings(1200),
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
