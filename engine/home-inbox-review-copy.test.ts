import assert from "node:assert/strict";
import { test } from "node:test";
import { filingChoices } from "./activity/filing-evidence.ts";
import {
	emailSuggestionTitle,
	filingEmailTitle,
	savedEmailTitle,
} from "./home-email-title.ts";
import {
	createHomeReviewCopy,
	emailDecisionCount,
	reviewCard,
	unconfirmedDelivery,
} from "./home-inbox-review-copy.ts";
import {
	homeContactLabel,
	homeDisplayText,
	homeStepText,
	homeWhy,
} from "./home-steps.ts";

const {
	conversationReviewText,
	shortEmailExcerpt,
	emailRequest,
	receivedEmail,
	suggestionCardTitle,
	emailSuggestionText,
	deliveryWhy,
	draftReviewText,
} = createHomeReviewCopy({
	emailSuggestionTitle,
	filingChoices,
	filingEmailTitle,
	homeContactLabel,
	homeDisplayText,
	homeStepText,
	homeWhy,
	savedEmailTitle,
});

const activity = { today: "2026-01-08", contacts: [] };
const email = {
	email_sender: "Pat Example",
	email_at: "2026-01-08T02:00:00Z",
	email_summary: null,
	email_action_title: null,
	email_quote: null,
};
const decisions = {
	id: "main",
	suggestions: [{ id: "follow-up" }],
	filing_members: null,
};
const suggestion = {
	...email,
	...decisions,
	kind: "next_step",
	context_label: "Example Clinic",
	decision_label: null,
	suggestion_title: "**Send the floor plan**",
	evidence: null,
	filing_scope: null,
	email_subject: "Re: Floor plan",
	snoozed_until: null,
} satisfies Parameters<typeof emailSuggestionText>[0];
const draft = {
	...email,
	...decisions,
	status: "pending",
	email_activity_id: "email-1",
	deal_id: "deal-1",
	context_label: "Example Clinic",
	sent_confirmed: false,
	schedule_waiting: false,
	failure_reason: null,
	snoozed_until: null,
} satisfies Parameters<typeof draftReviewText>[0];

test("review card IDs, versions, and dates describe the displayed row", () => {
	const row = {
		id: "example",
		source_version: "source-2",
		source_change_id: "change-1",
		mark_version: null,
		activity_at: "2026-01-08T09:00:00-06:00",
		snoozed_until: "2026-01-09T09:00:00-06:00",
		context_label: "Example Clinic",
		open_url: "/deals/example",
	};
	assert.deepEqual(reviewCard(row, "proposal", "email_proposal", "failed"), {
		item_id: "suggestion:example",
		source_type: "email_proposal",
		source_id: "example",
		source_version: "source-2",
		source_state: "failed",
		base_version: "change-1:0:snoozed",
		activity_at: "2026-01-08T15:00:00.000Z",
		completed_at: null,
		hold_until: null,
		snoozed_until: "2026-01-09T15:00:00.000Z",
		disposition: "snoozed",
		section: "snoozed",
		unseen: false,
		context_label: "Example Clinic",
		open_url: "/deals/example",
		tile: "inbox",
		action_id: null,
		action_version: null,
		waiting_version: 0,
		waiting_on: null,
	});
	const working = reviewCard(row, "reply_draft", "notification", "working");
	assert.equal(working.item_id, "reply_draft:example");
	assert.equal(working.section, "working");
	assert.equal(working.disposition, "snoozed");
	assert.equal(
		reviewCard(row, "proposal", "capture_session", "done").section,
		"done",
	);
	const completed = reviewCard(
		{ ...row, mark_version: "7" },
		"proposal",
		"capture_session",
		"done",
		"2026-01-08T11:00:00-06:00",
	);
	assert.equal(completed.completed_at, "2026-01-08T17:00:00.000Z");
	assert.equal(completed.snoozed_until, null);
	assert.equal(completed.disposition, "inbox");
	assert.equal(completed.section, "done");
	assert.equal(completed.base_version, "change-1:7:inbox");
	assert.equal(
		reviewCard(
			{ ...row, snoozed_until: null },
			"proposal",
			"email_proposal",
			"needs_attention",
		).section,
		"inbox",
	);
});

test("conversation copy orders evidence, source, proposal, and decision count", () => {
	const call = {
		...suggestion,
		kind: "phase_move",
		decision_label: "**Negotiation**",
		contact_name: "Pat Example",
		source_at: email.email_at,
		evidence: "**The tour went well.**",
		source_summary: "The clinic called.",
		suggestions: [{ id: "phase" }, { id: "follow-up" }],
	} satisfies Parameters<typeof conversationReviewText>[0];
	assert.deepEqual(conversationReviewText(call, "Call", activity), {
		title: "Move Example Clinic to Negotiation",
		why: "The tour went well. Call with Pat Example yesterday. Proposed: Send the floor plan. 2 decisions to review.",
		primary_action: "Review suggestions",
	});
	const meeting = {
		...call,
		context_label: null,
		contact_name: null,
		evidence: null,
		source_summary: "Send the floor plan.",
		suggestions: decisions.suggestions,
	};
	assert.deepEqual(conversationReviewText(meeting, "Meeting", activity), {
		title: "Phase change",
		why: "Send the floor plan. Meeting yesterday.",
		primary_action: "Review suggestions",
	});
	const missing = {
		...meeting,
		contact_name: "Pat Example",
		source_at: null,
		source_summary: null,
	};
	assert.equal(
		conversationReviewText(missing, "Call", activity).title,
		"Move Pat Example to Negotiation",
	);
	assert.equal(
		conversationReviewText(missing, "Call", activity).why,
		"Send the floor plan.",
	);
	assert.equal(
		conversationReviewText(
			{ ...missing, suggestion_title: null },
			"Call",
			activity,
		).why,
		"Source details unavailable.",
	);
});

test("email excerpts stop at quoted replies and signatures", () => {
	for (const boundary of [
		"> Earlier reply",
		"--",
		"From: Pat Example",
		"Sent: yesterday",
		"To: Pat Example",
		"Subject: Floor plan",
		"On Tuesday Pat wrote:",
		"Best,",
		"Regards!",
		"Thanks",
		"Thank you.",
		"Sincerely,",
	]) {
		assert.equal(
			shortEmailExcerpt(
				`November 8 works for the tour.\n\n${boundary}\nCall me.`,
			),
			"November 8 works for the tour.",
			boundary,
		);
	}
	assert.equal(shortEmailExcerpt(null), "");
});

test("email excerpts prefer the shortest eligible request over facts and skip phone numbers", () => {
	assert.equal(
		shortEmailExcerpt(
			`November 8 works.\nCould you please send the floor plan?\nCall (202) 555-0142.\nPlease send it.\nSend this`,
		),
		"Please send it.",
	);
	assert.equal(
		shortEmailExcerpt(
			"Please note this. Please see attached. The tour is on November 8. November 9 is confirmed.",
		),
		"November 9 is confirmed.",
	);
	assert.equal(
		shortEmailExcerpt(
			"The permit packet was received. It arrived. November 8 works for the tour.",
		),
		"It arrived.",
	);
	assert.equal(
		shortEmailExcerpt("The plan was received."),
		"The plan was received.",
	);
	assert.equal(
		shortEmailExcerpt("Call (202) 555-0142. Could you see Subject: Plans?"),
		"",
	);
});

test("email request prefers the cleaned summary and falls back to the quote", () => {
	const quoted = {
		email_quote: "Please send the plan.",
		email_summary: "Fwd: Re: Pat Example asked for the **lease**.",
	};
	assert.equal(emailRequest(quoted), "Pat Example asked for the lease.");
	assert.equal(
		emailRequest({ ...quoted, email_summary: "Re:" }),
		"Please send the plan.",
	);
	assert.equal(emailRequest(email), "");
});

test("received email names the sender only when the request does not lead with it", () => {
	assert.equal(
		receivedEmail(email, "Pat Example asked for the plan.", activity),
		"Email yesterday",
	);
	assert.equal(
		receivedEmail(email, "Pat Exampleton asked for the plan.", activity),
		"Email from Pat Example yesterday",
	);
	assert.equal(
		receivedEmail({ ...email, email_at: "unknown" }, "", activity),
		"Email from Pat Example",
	);
	assert.equal(
		receivedEmail({ email_sender: null, email_at: null }, "", activity),
		"Email",
	);
});

test("email decision counts deduplicate suggestions, filing members, and the pending draft", () => {
	const filing = {
		...decisions,
		suggestions: [{ id: "follow-up" }, { id: "follow-up" }],
		filing_members: [{ id: "follow-up" }, { id: "filing" }],
	};
	assert.equal(emailDecisionCount(filing), 2);
	assert.equal(emailDecisionCount({ ...filing, status: "pending" }), 2);
	const pending = { ...draft, ...filing };
	assert.equal(emailDecisionCount(pending), 3);
	assert.equal(emailDecisionCount({ ...pending, id: "filing" }), 2);
	assert.equal(emailDecisionCount({ ...pending, status: "approved" }), 2);
	assert.equal(emailDecisionCount({ ...pending, filing_members: [] }), 1);
	assert.equal(
		emailDecisionCount({ ...pending, suggestions: null, filing_members: null }),
		0,
	);
});

test("suggestion titles prioritize filing review, saved wording, filing, and the default", () => {
	const filing = {
		...suggestion,
		kind: "file_to_deal",
		email_action_title: "Review: **Check the filing**",
	} as const;
	assert.equal(
		suggestionCardTitle(filing, true),
		"Where to file Pat Example's email — Floor plan",
	);
	assert.equal(suggestionCardTitle(filing, false), "Check the filing");
	assert.equal(
		suggestionCardTitle({ ...filing, email_action_title: null }, false),
		"File Pat Example's email — Floor plan",
	);
	assert.equal(
		suggestionCardTitle(
			{
				...filing,
				kind: "possible_new_deal",
				email_action_title: "X".repeat(91),
			},
			false,
		),
		"File Pat Example's email — Floor plan",
	);
	assert.equal(
		suggestionCardTitle(suggestion, false),
		"Follow-up — Example Clinic",
	);
});

test("email suggestion copy uses the subject for follow-ups and includes grouped decisions", () => {
	assert.deepEqual(
		emailSuggestionText(
			{
				...suggestion,
				evidence: "Skip this evidence.",
				filing_members: [{ id: "filing" }],
			},
			activity,
		),
		{
			title: "Follow-up — Example Clinic",
			why: "Floor plan. Email from Pat Example yesterday. Proposed follow-up: Send the floor plan. 2 decisions to review.",
			primary_action: "Review follow-up",
		},
	);
});

test("filing choices determine the suggestion action and remain visible when snoozed", () => {
	const filing = {
		...suggestion,
		kind: "file_to_deal",
		evidence: "Please file the plan.",
		email_subject: null,
	} as const;
	const vendor = emailSuggestionText(
		{ ...filing, filing_scope: "vendor" },
		activity,
	);
	assert.equal(vendor.title, "Where to file Pat Example's email");
	assert.equal(vendor.primary_action, "Choose vendor");
	assert.equal(
		vendor.why,
		"Please file the plan. Email from Pat Example yesterday. Suggested deal is Example Clinic.",
	);
	assert.deepEqual(vendor.filing_choices, [
		{ kind: "vendor", label: "Choose vendor" },
	]);
	assert.equal(
		emailSuggestionText(
			{ ...filing, email_summary: "The floor plan arrived." },
			activity,
		).why,
		"The floor plan arrived. Email from Pat Example yesterday. Please file the plan. Suggested deal is Example Clinic.",
	);
	const both = {
		...filing,
		filing_scope: "both",
		email_quote: "Please send the plan.",
		email_summary: "Pat Example asked for the plan.",
	};
	const visible = emailSuggestionText(both, activity);
	assert.equal(
		visible.why,
		"Pat Example asked for the plan. Email yesterday. Suggested deal is Example Clinic.",
	);
	assert.equal(visible.primary_action, "Review filing");
	assert.deepEqual(visible.filing_choices, [
		{ kind: "deal", label: "Choose deal" },
		{ kind: "vendor", label: "Choose vendor" },
	]);
	assert.deepEqual(
		emailSuggestionText({ ...both, snoozed_until: "2026-01-09" }, activity),
		{ ...visible, primary_action: null },
	);
});

test("email suggestion kinds supply the action and supporting detail", () => {
	const cases = [
		[
			"next_step",
			"Review follow-up",
			"Proposed follow-up: Send the floor plan",
		],
		["file_to_deal", "Choose deal", "Suggested deal is Example Clinic"],
		["possible_new_deal", "Choose deal", "Choose deal"],
		["phase_move", "Review phase change", "Proposed phase is Negotiation"],
		["new_lead", "Review lead", "Proposed lead is Example Clinic"],
		["email_lead", "Review lead", "Review the possible lead"],
		[
			"lead_stage_move",
			"Review lead stage",
			"Proposed lead stage is Negotiation",
		],
		["log_call", "Review call note", "Send the floor plan"],
	] as const;
	for (const [kind, action, detail] of cases) {
		const rendered = emailSuggestionText(
			{
				...suggestion,
				kind,
				decision_label: "Negotiation",
				email_subject: null,
			},
			activity,
		);
		assert.equal(rendered.primary_action, action, kind);
		assert.equal(
			rendered.why,
			`Email from Pat Example yesterday. ${detail}.`,
			kind,
		);
	}
});

test("unconfirmed delivery matches only the numeric reason code", () => {
	assert.equal(unconfirmedDelivery("unconfirmed_after_17"), true);
	for (const reason of [
		null,
		"unconfirmed_after_",
		"unconfirmed_after_-1",
		"unconfirmed_after_17s",
		"retry_unconfirmed_after_17",
	]) {
		assert.equal(unconfirmedDelivery(reason), false, String(reason));
	}
});

test("delivery reasons show plain copy for every known code and never expose internal failure codes", () => {
	const cases = [
		["aborted_before_dispatch", "The send stopped before the reply went out."],
		["submission_recipients_invalid", "The reply's recipients were invalid."],
		["submission_hash_mismatch", "The reply did not match the approved draft."],
		[
			"submission_attachment_mismatch",
			"The attachments did not match the approved draft.",
		],
		["attachment_missing", "An attachment could not be found."],
		["attachment_settings_missing", "The attachment folder was unavailable."],
		["attachment_root_missing", "The attachment folder was unavailable."],
		["attachment_path_not_absolute", "An attachment could not be opened."],
		["attachment_outside_root", "An attachment could not be opened."],
		["attachment_not_regular_file", "An attachment could not be opened."],
		["attachment_unreadable", "An attachment could not be opened."],
		["attachments_too_large", "The attachments were too large to send."],
		["invalid_submission", "Outlook received an invalid reply submission."],
		[
			"failed:abort_cleanup_failed",
			"Outlook could not clean up the interrupted send.",
		],
		[
			"unconfirmed_after_17",
			"Outlook could not confirm that the reply was sent.",
		],
		["**Mailbox disconnected**", "Mailbox disconnected."],
		["  ", "No delivery reason was recorded."],
		[null, "No delivery reason was recorded."],
	] as const;
	for (const [reason, why] of cases)
		assert.equal(deliveryWhy(reason), why, String(reason));
	for (const reason of [
		"failed:example",
		"refused:example",
		"draft:example",
		"outlook_error:example",
		"timeout_17",
	]) {
		assert.equal(
			deliveryWhy(reason),
			"Outlook reported a delivery failure.",
			reason,
		);
	}
});

test("pending draft copy prefers a saved title and counts grouped decisions on the dashboard", () => {
	const grouped = {
		...draft,
		email_action_title: "Review: **Send the plan**",
		filing_members: [{ id: "filing" }],
	};
	assert.deepEqual(draftReviewText(grouped, true, activity), {
		title: "Send the plan",
		why: "Email from Pat Example yesterday. Review the drafted reply. 3 decisions to review.",
		primary_action: "Review reply",
	});
	assert.deepEqual(
		draftReviewText(
			{
				...grouped,
				email_quote: "Please send the plan.",
				snoozed_until: "2026-01-09",
			},
			false,
			activity,
		),
		{
			title: "Send the plan",
			why: "Please send the plan. Email from Pat Example yesterday.",
			primary_action: null,
		},
	);
	assert.equal(
		draftReviewText({ ...draft, deal_id: null }, false, activity).title,
		"Reply to Pat Example",
	);
});

test("draft copy distinguishes unconfirmed, sent, scheduled, and failed delivery", () => {
	const sent = {
		...draft,
		status: "sent",
		email_action_title: "Saved pending title",
	} as const;
	assert.deepEqual(draftReviewText(sent, false, activity), {
		title: "Sending: reply to Pat Example about Example Clinic",
		why: "Email from Pat Example yesterday.",
		primary_action: null,
	});
	assert.equal(
		draftReviewText({ ...sent, sent_confirmed: true }, false, activity).title,
		"Sent: reply to Pat Example about Example Clinic",
	);
	assert.equal(
		draftReviewText({ ...sent, schedule_waiting: true }, false, activity).title,
		"Scheduled: reply to Pat Example about Example Clinic",
	);
	const failed = {
		...draft,
		status: "failed",
		failure_reason: "attachment_missing",
	} as const;
	assert.deepEqual(draftReviewText(failed, true, activity), {
		title: "Reply failed — Pat Example",
		why: "An attachment could not be found.",
		primary_action: "Review delivery",
	});
	assert.equal(
		draftReviewText({ ...failed, snoozed_until: "2026-01-09" }, true, activity)
			.primary_action,
		null,
	);
});
