import { type Expression, sql } from "kysely";
import { filingReviewTitle } from "./activity/filing-evidence.ts";
import { homeDisplayText, homeStepText } from "./home-steps.ts";
import { firstHomeTitle, homeTitle, savedHomeTitle } from "./home-title.ts";
import type { JsonObject } from "./next-database.d.ts";
import { emailTopic } from "./plain-activity.ts";

// LIMIT keeps the summary lookup tied to the source email in the query plan.
export const currentEmailSummary = (activityId: Expression<string | null>) =>
	sql<{ text: string; provenance: JsonObject }>`(
		select text, provenance from email_current_summary where activity_id = ${activityId} limit 1
	)`;

export const savedEmailAction = sql<string | null>`
	case when jsonb_typeof(summary.provenance->'action_title') = 'string'
		then summary.provenance->>'action_title' end`;

export function savedEmailTitle(action: string | null) {
	return savedHomeTitle(homeStepText(action ?? ""));
}

type EmailSuggestionKind =
	| "next_step"
	| "file_to_deal"
	| "possible_new_deal"
	| "phase_move"
	| "new_lead"
	| "email_lead"
	| "lead_stage_move"
	| "log_call";

export function emailSuggestionTitle({
	kind,
	email_action_title,
	email_sender,
	context_label,
	decision_label,
}: {
	kind: EmailSuggestionKind;
	email_action_title: string | null;
	email_sender: string | null;
	context_label: string | null;
	decision_label: string | null;
}) {
	const sender = homeDisplayText(email_sender);
	const target =
		kind === "file_to_deal" || kind === "possible_new_deal"
			? sender
			: homeDisplayText(context_label) || sender;
	return (
		savedEmailTitle(email_action_title) ||
		homeTitle(kind, target, homeDisplayText(decision_label))
	);
}

// Filing cards for several emails from one sender stay distinct by the email's own subject.
export function filingEmailTitle({
	review,
	email_sender,
	email_subject,
}: {
	review: boolean;
	email_sender: string | null;
	email_subject: string | null;
}) {
	const sender = homeDisplayText(email_sender);
	const topic = homeDisplayText(emailTopic(email_subject, []));
	const verb = review ? "Where to file" : "File";
	const email = sender ? `${sender}'s email` : "email";
	return firstHomeTitle(
		...(topic ? [`${verb} ${email} — ${topic}`, `${verb}: ${topic}`] : []),
		review
			? sender
				? `${verb} ${email}`
				: filingReviewTitle
			: `${verb} ${email}`,
		review ? filingReviewTitle : "File email",
	);
}
