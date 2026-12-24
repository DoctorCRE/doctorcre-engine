import { plainDocText } from "./doc-work-text.ts";
import { homeTitle } from "./home-title.ts";
import {
	type ActivityContact,
	activityWhen,
	emailTopic,
} from "./plain-activity.ts";

export type ReviewCardRow = {
	id: string;
	source_version: string;
	source_change_id: string;
	activity_at: string;
	context_label: string | null;
	open_url: string | null;
};

type ReviewSource = "email_proposal" | "capture_session" | "notification";
type ReviewState = "working" | "failed" | "needs_attention" | "done";
export type ReviewKind = "proposal" | "reply_draft";
export type ReviewMark = {
	mark_item_id: string;
	mark_version: string | null;
	snoozed_until: string | null;
	waiting_reason: string | null;
};

export type ReviewEmailContext = {
	email_sender: string | null;
	email_at: string | null;
	email_summary: string | null;
	email_action_title: string | null;
	email_quote: string | null;
};

export type DraftStatus = "pending" | "approved" | "failed" | "sent";

type EmailDecisions = {
	id: string;
	suggestions: readonly { id: string }[] | null;
	filing_members: readonly { id: string }[] | null;
};

type ReviewCopy = {
	context_label: string | null;
} & Pick<ReviewMark, "snoozed_until">;

type ConversationReview = Pick<
	EmailSuggestionReview,
	"kind" | "context_label" | "decision_label" | "suggestion_title" | "evidence"
> & {
	contact_name: string | null;
	source_at: string | null;
	source_summary: string | null;
	suggestions: readonly unknown[];
};

type EmailSuggestionReview = ReviewCopy &
	ReviewEmailContext &
	EmailDecisions & {
		kind: keyof typeof emailActions;
		evidence: string | null;
		filing_scope: string | null;
		email_subject: string | null;
		decision_label: string | null;
		suggestion_title: string | null;
	};

type DraftReview = ReviewCopy &
	ReviewEmailContext &
	EmailDecisions & {
		status: DraftStatus;
		sent_confirmed: boolean;
		schedule_waiting: boolean;
		failure_reason: string | null;
		email_activity_id: string;
		deal_id: string | null;
	};

type HomeActivity = { today: string; contacts: readonly ActivityContact[] };
type EmailSuggestionTitle = Pick<
	EmailSuggestionReview,
	| "kind"
	| "email_action_title"
	| "email_sender"
	| "context_label"
	| "decision_label"
>;
type FilingEmailTitle = Pick<
	EmailSuggestionReview,
	"email_sender" | "email_subject"
> & { review: boolean };

type ReviewCopyFormatters = {
	emailSuggestionTitle: (suggestion: EmailSuggestionTitle) => string;
	filingChoices: (scope: string | null) => { kind: string; label: string }[];
	filingEmailTitle: (email: FilingEmailTitle) => string;
	homeContactLabel: (name: string | null, activity: HomeActivity) => string;
	homeDisplayText: (text: string | null) => string;
	homeStepText: (text: string) => string;
	homeWhy: (...facts: (string | null)[]) => string;
	savedEmailTitle: (action: string | null) => string;
};

export function reviewCard(
	row: ReviewCardRow & Pick<ReviewMark, "mark_version" | "snoozed_until">,
	kind: ReviewKind,
	source_type: ReviewSource,
	source_state: ReviewState,
	completed_at: string | null = null,
) {
	const snoozed_until =
		row.snoozed_until && !completed_at
			? new Date(row.snoozed_until).toISOString()
			: null;
	const disposition = snoozed_until ? "snoozed" : "inbox";
	const section =
		source_state === "done"
			? "done"
			: source_state === "working"
				? "working"
				: disposition;
	return {
		item_id: `${kind === "proposal" ? "suggestion" : kind}:${row.id}`,
		source_type,
		source_id: row.id,
		source_version: row.source_version,
		source_state,
		base_version: `${row.source_change_id}:${row.mark_version ?? "0"}:${disposition}`,
		activity_at: new Date(row.activity_at).toISOString(),
		completed_at: completed_at ? new Date(completed_at).toISOString() : null,
		hold_until: null,
		snoozed_until,
		disposition,
		section,
		unseen: false,
		context_label: row.context_label,
		open_url: row.open_url,
		tile: "inbox" as const,
		action_id: null,
		action_version: null,
		waiting_version: 0,
		waiting_on: null,
	};
}

const requestStart =
	/^(?:please (?!note\b|see attached\b)|(?:can|could|would|will) you\b|(?:i|we) (?:need|would like)\b|(?:asked|requested|review|confirm|send|call|check|schedule)\b)/i;
const calendarDate =
	/\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?) \d{1,2}\b/i;
const scheduleDecision =
	/\b(?:works?|confirmed|scheduled|set for|available)\b/i;

export const emailActions = {
	next_step: "Review follow-up",
	file_to_deal: "Choose deal",
	possible_new_deal: "Choose deal",
	phase_move: "Review phase change",
	new_lead: "Review lead",
	email_lead: "Review lead",
	lead_stage_move: "Review lead stage",
	log_call: "Review call note",
} as const;

export function emailDecisionCount(
	card: EmailDecisions &
		Partial<Pick<DraftReview, "email_activity_id" | "status">>,
) {
	const ids = new Set(card.suggestions?.map(({ id }) => id));
	for (const member of card.filing_members ?? []) ids.add(member.id);
	if (
		card.filing_members?.length &&
		"email_activity_id" in card &&
		card.status === "pending"
	)
		ids.add(card.id);
	return ids.size;
}

export const unconfirmedDelivery = (reason: string | null) =>
	/^unconfirmed_after_\d+$/.test(reason ?? "");

// The Engine supplies the formatters because their modules also import the review reader indirectly.
export function createHomeReviewCopy({
	emailSuggestionTitle,
	filingChoices,
	filingEmailTitle,
	homeContactLabel,
	homeDisplayText,
	homeStepText,
	homeWhy,
	savedEmailTitle,
}: ReviewCopyFormatters) {
	function conversationReviewText(
		suggestion: ConversationReview,
		kind: "Call" | "Meeting",
		activity: HomeActivity,
	) {
		const contact = homeContactLabel(suggestion.contact_name, activity);
		const when = activityWhen(suggestion.source_at, activity.today);
		const proposed = homeDisplayText(suggestion.suggestion_title);
		const evidence =
			homeDisplayText(plainDocText(suggestion.evidence ?? "")) ||
			homeDisplayText(suggestion.source_summary);
		const count = suggestion.suggestions.length;
		return {
			title: homeTitle(
				suggestion.kind,
				homeDisplayText(suggestion.context_label) || contact,
				homeDisplayText(suggestion.decision_label),
			),
			why: homeWhy(
				evidence || proposed || "Source details unavailable",
				when ? `${kind}${contact ? ` with ${contact}` : ""} ${when}` : null,
				proposed &&
					evidence &&
					evidence.replace(/\.$/, "") !== proposed.replace(/\.$/, "")
					? `Proposed: ${proposed}`
					: null,
				count > 1 ? `${count} decisions to review` : null,
			),
			primary_action: "Review suggestions",
		};
	}

	function shortEmailExcerpt(evidence: string | null) {
		const [body = ""] = (evidence ?? "").split(
			/^\s*(?:>|--|from:|sent:|to:|subject:|on .+ wrote:|(?:best|regards|thanks|thank you|sincerely)[,.!]?\s*$)/im,
		);
		let request = "";
		let fact = "";
		for (const sentence of body.split(/(?<=[.!?])\s+|\r?\n/)) {
			const text = homeDisplayText(sentence);
			if (
				!/[.!?]$/.test(text) ||
				/\b(?:From|Sent|Subject|To):|(?:\d[ ().+-]*){10}/i.test(text)
			)
				continue;
			if (requestStart.test(text)) {
				if (!request || text.length < request.length) request = text;
			} else if (
				((calendarDate.test(text) && scheduleDecision.test(text)) ||
					/\b(?:arrived|was received)\.$/i.test(text)) &&
				(!fact || text.length < fact.length)
			) {
				fact = text;
			}
		}
		return request || fact;
	}

	function emailRequest(
		email: Pick<ReviewEmailContext, "email_summary" | "email_quote">,
	) {
		return (
			homeDisplayText(emailTopic(email.email_summary, [])) ||
			shortEmailExcerpt(email.email_quote)
		);
	}

	function receivedEmail(
		email: Pick<ReviewEmailContext, "email_at" | "email_sender">,
		request: string,
		activity: HomeActivity,
	) {
		const sender = homeContactLabel(email.email_sender, activity);
		const from =
			sender && !request.startsWith(`${sender} `) ? ` from ${sender}` : "";
		const at = email.email_at;
		const when =
			at && Number.isFinite(Date.parse(at))
				? activityWhen(at, activity.today)
				: "";
		return [`Email${from}`, when].filter(Boolean).join(" ");
	}

	function suggestionCardTitle(
		suggestion: EmailSuggestionReview,
		filingReview: boolean,
	) {
		if (filingReview) return filingEmailTitle({ ...suggestion, review: true });
		const saved = savedEmailTitle(suggestion.email_action_title);
		if (saved) return saved;
		return suggestion.kind === "file_to_deal" ||
			suggestion.kind === "possible_new_deal"
			? filingEmailTitle({ ...suggestion, review: false })
			: emailSuggestionTitle(suggestion);
	}

	function emailSuggestionText(
		suggestion: EmailSuggestionReview,
		activity: HomeActivity,
	) {
		const target = homeDisplayText(suggestion.context_label);
		const destination = homeDisplayText(suggestion.decision_label);
		const proposed = homeStepText(suggestion.suggestion_title ?? "");
		const evidence =
			suggestion.email_quote || suggestion.kind === "next_step"
				? ""
				: homeDisplayText(
						emailTopic(plainDocText(suggestion.evidence ?? ""), []),
					);
		const request =
			emailRequest(suggestion) ||
			evidence ||
			homeDisplayText(emailTopic(suggestion.email_subject, []));
		const choices = filingChoices(suggestion.filing_scope);
		const action =
			choices.length > 1
				? "Review filing"
				: (choices[0]?.label ?? emailActions[suggestion.kind]);
		const details = {
			next_step: proposed && `Proposed follow-up: ${proposed}`,
			file_to_deal: target && `Suggested deal is ${target}`,
			possible_new_deal: null,
			phase_move: destination && `Proposed phase is ${destination}`,
			new_lead: target && `Proposed lead is ${target}`,
			email_lead: "Review the possible lead",
			lead_stage_move: destination && `Proposed lead stage is ${destination}`,
			log_call: proposed,
		}[suggestion.kind];
		const count = emailDecisionCount(suggestion);
		const filingReview = choices.length > 0;
		return {
			title: suggestionCardTitle(suggestion, filingReview),
			why: homeWhy(
				request,
				receivedEmail(suggestion, request, activity),
				evidence !== request ? evidence : null,
				details || (request ? null : action),
				count > 1 ? `${count} decisions to review` : null,
			),
			primary_action: suggestion.snoozed_until ? null : action,
			...(choices.length > 0 && { filing_choices: choices }),
		};
	}

	function deliveryWhy(reason: string | null) {
		switch (reason) {
			case "aborted_before_dispatch":
				return "The send stopped before the reply went out.";
			case "submission_recipients_invalid":
				return "The reply's recipients were invalid.";
			case "submission_hash_mismatch":
				return "The reply did not match the approved draft.";
			case "submission_attachment_mismatch":
				return "The attachments did not match the approved draft.";
			case "attachment_missing":
				return "An attachment could not be found.";
			case "attachment_settings_missing":
			case "attachment_root_missing":
				return "The attachment folder was unavailable.";
			case "attachment_path_not_absolute":
			case "attachment_outside_root":
			case "attachment_not_regular_file":
			case "attachment_unreadable":
				return "An attachment could not be opened.";
			case "attachments_too_large":
				return "The attachments were too large to send.";
			case "invalid_submission":
				return "Outlook received an invalid reply submission.";
			case "failed:abort_cleanup_failed":
				return "Outlook could not clean up the interrupted send.";
			default:
				if (unconfirmedDelivery(reason))
					return "Outlook could not confirm that the reply was sent.";
				if (
					/^(?:failed:|refused:|draft:|[a-z]+(?:_[a-z]+)+:|[a-z\d]+(?:_[a-z\d]+)+$)/.test(
						reason ?? "",
					)
				)
					return "Outlook reported a delivery failure.";
				return homeWhy(
					homeDisplayText(reason) || "No delivery reason was recorded",
				);
		}
	}

	function draftReviewText(
		draft: DraftReview,
		dashboard: boolean,
		activity: HomeActivity,
	) {
		const status =
			draft.status === "sent" && !draft.sent_confirmed
				? "approved"
				: draft.status;
		const sender = homeDisplayText(draft.email_sender);
		const target = draft.deal_id ? homeDisplayText(draft.context_label) : "";
		const request = emailRequest(draft);
		const decisions = dashboard ? emailDecisionCount(draft) : 0;
		const why = homeWhy(
			request,
			receivedEmail(draft, request, activity),
			!request && draft.status === "pending"
				? "Review the drafted reply"
				: null,
			decisions > 1 ? `${decisions} decisions to review` : null,
		);
		const action =
			draft.status === "pending"
				? "Review reply"
				: draft.status === "failed"
					? "Review delivery"
					: null;
		return {
			title:
				(draft.status === "pending" &&
					savedEmailTitle(draft.email_action_title)) ||
				homeTitle(
					draft.schedule_waiting ? "reply_scheduled" : `reply_${status}`,
					sender,
					target,
				),
			why: draft.status === "failed" ? deliveryWhy(draft.failure_reason) : why,
			primary_action: draft.snoozed_until ? null : action,
		};
	}

	return {
		conversationReviewText,
		shortEmailExcerpt,
		emailRequest,
		receivedEmail,
		suggestionCardTitle,
		emailSuggestionText,
		deliveryWhy,
		draftReviewText,
	};
}
