import {
	LEAD_SOPS_VERSION,
	type LeadSops,
} from "../../shared/lead-management.ts";

export const leadSops: LeadSops = {
	schema_version: LEAD_SOPS_VERSION,
	sops: [
		{
			id: "inbound_speed_to_lead",
			title: "5-Minute Inbound Speed to Lead",
			entry_step_id: "check_time",
			steps: [
				{
					kind: "decision",
					id: "check_time",
					question:
						"Is it between 8 a.m. and 8 p.m. where the prospect is? Confirm Eastern or Central time.",
					choices: [
						{
							label: "Inside the calling window",
							next_step_id: "choose_offer",
						},
						{
							label: "Outside the calling window",
							next_step_id: "next_morning",
						},
					],
				},
				{
					kind: "instruction",
					id: "next_morning",
					title: "Acknowledge by email",
					instructions: [
						"Reply by email within five minutes and schedule the callback for the next local calling window.",
					],
					script:
						"Thanks for reaching out. I can call tomorrow morning or send the details by email. Which works for you?",
					next_step_id: "consent",
				},
				{
					kind: "decision",
					id: "choose_offer",
					question: "What did the prospect ask for?",
					choices: [
						{ label: "Opening a practice", next_step_id: "opening" },
						{ label: "Lease or location options", next_step_id: "lease" },
						{ label: "General inquiry or referral", next_step_id: "referral" },
					],
				},
				{
					kind: "instruction",
					id: "opening",
					title: "Return the startup inquiry",
					instructions: [
						"Call within five minutes. Confirm their city, target opening date, and whether they have a budget.",
					],
					script:
						"You asked about opening a practice. I can send the opening budget worksheet and walk through the occupancy costs with you. Where are you looking?",
					next_step_id: "consent",
				},
				{
					kind: "instruction",
					id: "lease",
					title: "Return the location inquiry",
					instructions: [
						"Call within five minutes. Ask for the renewal deadline or target move date and the markets they would consider.",
					],
					script:
						"You asked about space options. I can send a short comparison of renewing and moving. When is your next lease decision?",
					next_step_id: "consent",
				},
				{
					kind: "instruction",
					id: "referral",
					title: "Return the referral or general inquiry",
					instructions: [
						"Call within five minutes. Name the source if appropriate and confirm the question before offering a next step.",
					],
					script:
						"Thanks for getting in touch. What decision are you trying to make about your practice space? I can send the most relevant checklist or set up a short call.",
					next_step_id: "consent",
				},
				{
					kind: "instruction",
					id: "consent",
					title: "Check consent and contact preferences",
					instructions: [
						"Use the 8 a.m. to 8 p.m. local calling window as brokerage policy. Honor do-not-contact records and opt-outs.",
						"Send a manual text only with documented SMS opt-in for that number. With no opt-in, use email or an eligible callback.",
						"Follow Florida Statutes § 501.059 and the TCPA rules in 47 CFR § 64.1200. Keep this cadence manual and record the channel, time, and consent.",
					],
					script: null,
					next_step_id: "cadence",
				},
				{
					kind: "instruction",
					id: "cadence",
					title: "First 14 days",
					instructions: [
						"Day 0. Make the callback and send the promised offer or a short email if you miss them.",
						"Day 1. Follow up in the channel they chose. Leave one concise message if appropriate.",
						"Days 3 and 7. Share a relevant resource or ask one question about timing.",
						"Day 14. Ask whether to close the loop or agree on a later check-in. End this cadence on a reply or opt-out.",
					],
					script:
						"Is practice space still on your list? I can check in closer to your target date if that would help.",
					next_step_id: "horizon",
				},
				{
					kind: "instruction",
					id: "horizon",
					title: "After Day 14",
					instructions: [
						"Decision within 90 days. Agree on a specific next date and the decision it supports.",
						"Decision in 3–12 months. Ask permission to check in monthly when there is a relevant update.",
						"Decision more than a year away. Offer a quarterly market update if they want it.",
						"Unknown timing or no response. Close the active cadence. Honor every opt-out.",
					],
					script: null,
					next_step_id: null,
				},
			],
		},
		{
			id: "walk_in",
			title: "Walk-In Cold-Call Playbook",
			entry_step_id: "plan_walk",
			steps: [
				{
					kind: "instruction",
					id: "plan_walk",
					title: "Plan a corridor loop",
					instructions: [
						"Group no-email lease prospects by corridor. Check office hours and bring a card and a one-page lease timing checklist for each stop.",
					],
					script: null,
					next_step_id: "visit",
				},
				{
					kind: "instruction",
					id: "visit",
					title: "Ask for the office manager",
					instructions: [
						"Keep the first visit brief. Ask who handles real estate decisions and when to return. Leave the checklist with staff if invited.",
					],
					script:
						"Could I leave a lease planning checklist for the person who handles the office lease? Is there a good time to come back briefly?",
					next_step_id: "log_visit",
				},
				{
					kind: "instruction",
					id: "log_visit",
					title: "Log the outcome",
					instructions: [
						"Record who you spoke with and the outcome. If welcome, schedule one follow-up visit. Stop if staff decline. Promote when the doctor engages.",
					],
					script: null,
					next_step_id: null,
				},
			],
		},
		{
			id: "outbound_email",
			title: "Outbound Email Guardrails",
			entry_step_id: "write_email",
			steps: [
				{
					kind: "instruction",
					id: "write_email",
					title: "Write one-to-one email",
					instructions: [
						"Use plain text, a truthful subject without clinical or patient phrasing, and one relevant offer. Identify yourself and make it easy to decline future emails.",
					],
					script:
						"If you would prefer that I stop emailing, just reply and I will close the loop.",
					next_step_id: "stop_email",
				},
				{
					kind: "instruction",
					id: "stop_email",
					title: "Respect replies and opt-outs",
					instructions: [
						"Check verification and do-not-contact status before sending. A reply, opt-out, or bounce stops the sequence. Confirm opt-outs in the contact record.",
					],
					script: null,
					next_step_id: null,
				},
			],
		},
	],
};
