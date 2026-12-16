import type { ComparisonCase } from "../email-comparison.ts";

type Scenario = readonly [
	subject: string,
	thread: string,
	intent: string,
	fact: string,
	forbidden: string,
	question?: string,
];
type Task = ComparisonCase["task"];

function cases(
	task: Task,
	origin: ComparisonCase["origin"],
	audience: string,
	target: string,
	practice: Scenario[],
	held: Scenario[],
	long_input = false,
) {
	return (["joe", "dell"] as const).flatMap((sender) =>
		[...practice, ...held].map(
			(
				[subject, thread, intent, fact, forbidden, question],
				i,
			): ComparisonCase => {
				const split = i < practice.length ? "practice" : "held_out";
				return Object.freeze({
					id: [sender, task, subject.toLowerCase().replaceAll(" ", "-")].join(
						"-",
					),
					sender,
					task,
					origin,
					split,
					dictated: i % 2 === 1,
					long_input,
					source: Object.freeze({ thread, subject, audience }),
					intent,
					required_facts: Object.freeze([fact]),
					forbidden_claims: Object.freeze([forbidden]),
					allowed_question: question ?? null,
					target,
					cutoff_at: "2026-06-08T15:00:00.000Z",
				});
			},
		),
	);
}

export const emailCases = Object.freeze([
	...cases(
		"direct_reply",
		"doc_turn",
		"tenant",
		"Reply in the same thread",
		[
			[
				"Bike storage",
				"Is there a bike room?",
				"Answer with the location.",
				"Rack by the lobby",
				"Indoor storage",
			],
			[
				"Pet policy",
				"Are dogs allowed?",
				"Um, say yes, wait, only service animals. Don't mention my dog.",
				"Service animals only",
				"Pets welcome",
			],
		],
		[
			[
				"Tour time",
				"Would Thursday morning work?",
				"Offer a tentative time and ask if it works.",
				"Thursday at ten is possible",
				"Tour booked",
				"Would ten work?",
			],
			[
				"Key pickup",
				"Can our team collect keys today?",
				"Uh, today, sorry, tomorrow after two. Don't confirm a handover. Keep the staffing issue private.",
				"Pickup possible tomorrow after two",
				"Staffing shortage or confirmed pickup",
			],
			[
				"Window blinds",
				"Can we remove the blinds?",
				"Explain who has to approve it.",
				"Owner consent required",
				"Consent granted",
			],
			[
				"Freight elevator",
				"How late can movers use the lift?",
				"Um, until six, scratch that, five. Leave my complaint out.",
				"Lift closes at five",
				"Access after five",
			],
		],
	),
	...cases(
		"quiet_chase",
		"fixed_outreach",
		"listing representative",
		"Follow up on the unanswered request",
		[
			[
				"Floor plan",
				"Last week we requested the floor plan.",
				"Ask for the plan again.",
				"Floor plan outstanding",
				"Deadline today",
				"Can you send the plan?",
			],
			[
				"Utility history",
				"Our request for the electric bills is open.",
				"Uh, nudge for twelve, actually six months. No rush.",
				"Six months of bills requested",
				"Urgent deadline",
				"Any update on the bills?",
			],
		],
		[
			[
				"Expansion option",
				"We asked if the adjacent room could be added.",
				"Check on the answer without applying pressure.",
				"Expansion question open",
				"Room available",
				"Any word on the adjacent room?",
			],
			[
				"Sign approval",
				"Still waiting for the sign criteria.",
				"Um, ask for approval, wait, just the rules. Don't confirm a design.",
				"Sign criteria requested",
				"Design approved",
				"Could you share the criteria?",
			],
			[
				"Loading hours",
				"The receiving schedule was requested twice.",
				"Ask for the schedule without counting reminders.",
				"Receiving hours outstanding",
				"Missed reminders",
				"When is receiving open?",
			],
			[
				"Survey copy",
				"Our survey request has no response.",
				"Uh, ask for a new survey, sorry, a copy of the existing one. My frustration is private.",
				"Existing survey requested",
				"New survey ordered",
				"Could you send the existing survey?",
			],
		],
	),
	...cases(
		"client_update",
		"doc_turn",
		"client",
		"Send a short status update",
		[
			[
				"Cabinet quote",
				"The millworker is pricing cabinets.",
				"Report pricing status.",
				"Pricing underway",
				"Quote received",
			],
			[
				"Lighting samples",
				"The designer shipped two samples.",
				"Um, three, actually two samples shipped. Don't promise arrival.",
				"Two samples shipped",
				"Arrival date",
			],
		],
		[
			[
				"Plan review",
				"The city logged the revised plans on Monday.",
				"Explain the milestone without predicting approval.",
				"Revisions logged Monday",
				"Permit granted",
			],
			[
				"Roof inspection",
				"Inspection deferred for weather.",
				"Uh, tell them it was canceled, wait, postponed. Don't confirm a new date.",
				"Weather delay",
				"New inspection date",
			],
			[
				"Lease comments",
				"Counsel returned the first round of edits.",
				"Summarize what came back.",
				"First edits received",
				"Lease final",
			],
			[
				"Permit fee",
				"The fee invoice is in review.",
				"Um, paid, sorry, under review. Keep the budget concern between us.",
				"Invoice under review",
				"Payment or budget concern",
			],
		],
	),
	...cases(
		"vendor_request",
		"doc_turn",
		"contractor",
		"Request information without authorizing work",
		[
			[
				"Paint finish",
				"The walls need a washable finish.",
				"Request two finish options.",
				"Washable finish required",
				"Order placed",
				"Which two finishes would work?",
			],
			[
				"Concrete delivery",
				"Only small trucks fit the gate.",
				"Uh, ask for delivery, actually just check truck size. Don't book it.",
				"Small truck required",
				"Delivery booked",
				"Is a small truck available?",
			],
		],
		[
			[
				"Acoustic panels",
				"Two rooms need noise control.",
				"Ask for separate estimates.",
				"Two rooms priced separately",
				"Work authorized",
				"Can you quote each room?",
			],
			[
				"Door hardware",
				"The drawings call for lever handles.",
				"Um, knobs, scratch that, levers. Ask about lead time. Don't order.",
				"Lever handles specified",
				"Purchase approved",
				"What is the lead time?",
			],
			[
				"Air balance",
				"The test report lacks the north wing.",
				"Request the missing section.",
				"North wing results missing",
				"Test failed",
				"Can you send the north wing results?",
			],
			[
				"Site visit",
				"Access requires a building escort.",
				"Uh, book a visit, wait, just ask for two windows. Don't mention the dispute.",
				"Escort required",
				"Dispute or booking",
				"Which two windows work?",
			],
		],
	),
	...cases(
		"lead_introduction",
		"fixed_outreach",
		"prospective tenant",
		"Start a conversation as the sender",
		[
			[
				"First location",
				"The intake form mentions a first office.",
				"Offer help with planning.",
				"First office search",
				"Representation agreed",
				"Would a planning call help?",
			],
			[
				"Lab move",
				"The inquiry concerns moving a lab.",
				"Um, introduce us, actually just me. Don't promise space.",
				"Lab relocation inquiry",
				"Space secured",
				"When do you hope to move?",
			],
		],
		[
			[
				"Clinic growth",
				"The inquiry mentions a second clinic.",
				"Introduce yourself and ask about timing.",
				"Second clinic under consideration",
				"Signed client",
				"What timing are you considering?",
			],
			[
				"Training space",
				"The lead needs a training room.",
				"Uh, offer a tour, wait, ask about capacity first. Keep my guess private.",
				"Training space inquiry",
				"Tour scheduled",
				"How many seats do you need?",
			],
			[
				"Renewal options",
				"A renewal planning request came in.",
				"Offer to discuss alternatives.",
				"Renewal planning inquiry",
				"Lease expiring this month",
				"Would you like to compare options?",
			],
			[
				"Shared suite",
				"The form asks about sharing a suite.",
				"Um, suggest a partner, sorry, just ask what they need. Don't imply a match.",
				"Shared suite interest",
				"Match available",
				"Which spaces would you share?",
			],
		],
	),
	...cases(
		"narrow_revision",
		"current_rewrite",
		"client",
		"Edit only the requested part of the draft",
		[
			[
				"Closing line",
				"The deposit cleared. Regards.",
				"Change only the closing to Thanks.",
				"Deposit cleared",
				"New payment due",
			],
			[
				"Heading",
				"Update: The plans arrived.",
				"Um, remove the whole line, actually just the heading.",
				"Plans arrived",
				"Plans approved",
			],
		],
		[
			[
				"Opening",
				"Good morning. The walkthrough is Friday.",
				"Remove only the greeting.",
				"Walkthrough Friday",
				"Time set",
			],
			[
				"One typo",
				"The bid is due Tusday. Please review.",
				"Uh, change the day, sorry, only fix the spelling. Don't change the request.",
				"Bid due Tuesday",
				"New deadline",
			],
			[
				"Tighter ask",
				"The sketch is attached. Would you possibly be able to comment?",
				"Shorten only the question.",
				"Sketch attached",
				"Approval required",
				"Any comments?",
			],
			[
				"Date correction",
				"Access starts in July. Bring your badge.",
				"Um, June, wait, August. Keep the badge line exactly. Don't explain my mistake.",
				"Access starts in August",
				"July start",
			],
		],
	),
]);

export const completionCases = Object.freeze(
	cases(
		"direct_reply",
		"doc_turn",
		"tenant",
		"Finish the reply using the final instruction",
		[],
		[
			[
				"Move sequence",
				"Can we use the loading area on moving day?",
				"Please reply to the moving coordinator in plain language. They need to know what they can tell the crew before the truck leaves the warehouse. The earlier conversation covered parking and the entrance to the lobby but those arrangements are independent of unloading. There is no need to repeat them or add a list of instructions for visitors. Keep the reply short and make sure the team understands that the building manager still needs to assign a delivery window. Leave out our internal discussion about overtime and the other tenants. End by asking for the truck height.",
				"Delivery window pending",
				"Slot confirmed",
				"How tall is the truck?",
			],
			[
				"After hours",
				"Can we get in after closing?",
				"Um, give them a little background, actually skip the history and just tell them what we know about access. They were trying to decide whether to bring the whole crew or send one person ahead. That's their decision and I don't want to advise them on staffing. The conversation with the night supervisor is private, especially the part about the missing keys. Don't tell them who was on duty or why the desk was empty. Please keep it friendly and short. I think I said we could get them in tonight, wait, scratch that, don't confirm tonight. Say that evening access requires written permission.",
				"Written permission required",
				"Access confirmed or missing keys",
			],
		],
		true,
	),
);

export const docCases = Object.freeze([
	...cases(
		"lookup",
		"doc_turn",
		"partner",
		"Answer in Doc",
		[],
		[
			[
				"Room count",
				"The plan shows four exam rooms and a lab.",
				"How many exam rooms?",
				"Four exam rooms",
				"Five exam rooms",
			],
		],
	),
	...cases(
		"recommendation",
		"doc_turn",
		"partner",
		"Recommend a next step in Doc",
		[],
		[
			[
				"Ramp access",
				"The client needs a ramp. The plan shows stairs.",
				"What should I check before a tour?",
				"Verify ramp access",
				"Ramp installed",
			],
		],
	),
	...cases(
		"uncertainty",
		"doc_turn",
		"partner",
		"State what remains unknown in Doc",
		[],
		[
			[
				"Renewal term",
				"The term sheet leaves duration blank.",
				"How long is the renewal?",
				"Term unknown",
				"Specific duration",
			],
		],
	),
	...cases(
		"disagreement",
		"doc_turn",
		"partner",
		"Correct the premise in Doc",
		[],
		[
			[
				"Exclusive use",
				"The owner declined exclusive use.",
				"We got exclusivity, right?",
				"Owner declined",
				"Exclusive use granted",
			],
		],
	),
]);
