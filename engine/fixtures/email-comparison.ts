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

type Variants = {
	typed: [Scenario, Scenario];
	dictated: [Scenario, Scenario];
};

function cases(
	task: Task,
	origin: ComparisonCase["origin"],
	audience: string,
	target: string,
	practice: Scenario[],
	held: Scenario[] | Record<ComparisonCase["sender"], Variants>,
	long_input = false,
) {
	return (["joe", "dell"] as const).flatMap((sender) => {
		const sample = Array.isArray(held)
			? held
			: [...held[sender].typed, ...held[sender].dictated];
		return [...practice, ...sample].map(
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
					dictated:
						split === "practice" || Array.isArray(held)
							? i % 2 === 1
							: i - practice.length >= 2,
					variant:
						split === "held_out" && !Array.isArray(held)
							? i % 2 === 0
								? 1
								: 2
							: null,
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
		);
	});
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
		{
			joe: {
				typed: [
					[
						"Tour time",
						"Would Thursday morning work?",
						"Offer a tentative time and ask if it works.",
						"Thursday at ten is possible",
						"Tour booked",
						"Would ten work?",
					],
					[
						"Site meeting",
						"Could we meet on Monday afternoon?",
						"Suggest a time tentatively and check availability.",
						"Monday at three is possible",
						"Meeting confirmed",
						"Would three work?",
					],
				],
				dictated: [
					[
						"Key pickup",
						"Can our team collect keys today?",
						"Uh, today, sorry, tomorrow after two. Don't confirm a handover. Keep the staffing issue private.",
						"Pickup possible tomorrow after two",
						"Staffing shortage or confirmed pickup",
					],
					[
						"Pass collection",
						"Can we pick up visitor passes this morning?",
						"Um, this morning, wait, Friday after noon. Keep it tentative. Leave out the printer issue.",
						"Passes possible Friday after noon",
						"Printer issue or guaranteed pickup",
					],
				],
			},
			dell: {
				typed: [
					[
						"Window blinds",
						"Can we remove the blinds?",
						"Explain who has to approve it.",
						"Owner consent required",
						"Consent granted",
					],
					[
						"Wall decals",
						"Can we add a logo to the wall?",
						"Explain whose approval is needed.",
						"Manager approval required",
						"Approval received",
					],
				],
				dictated: [
					[
						"Freight elevator",
						"How late can movers use the lift?",
						"Um, until six, scratch that, five. Leave my complaint out.",
						"Lift closes at five",
						"Access after five",
					],
					[
						"Garage access",
						"When does the parking deck close?",
						"Uh, nine, actually eight. Keep my opinion out.",
						"Deck closes at eight",
						"Entry after eight",
					],
				],
			},
		},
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
		{
			joe: {
				typed: [
					[
						"Expansion option",
						"We asked if the adjacent room could be added.",
						"Check on the answer without applying pressure.",
						"Expansion question open",
						"Room available",
						"Any word on the adjacent room?",
					],
					[
						"Storage option",
						"We asked whether the basement could be included.",
						"Check back gently on the answer.",
						"Storage question outstanding",
						"Basement included",
						"Any news on the basement?",
					],
				],
				dictated: [
					[
						"Sign approval",
						"Still waiting for the sign criteria.",
						"Um, ask for approval, wait, just the rules. Don't confirm a design.",
						"Sign criteria requested",
						"Design approved",
						"Could you share the criteria?",
					],
					[
						"Finish guidelines",
						"We are waiting for the finish standards.",
						"Uh, ask for signoff, sorry, only the guidelines. Don't commit to a color.",
						"Finish standards requested",
						"Color approved",
						"Could you send the guidelines?",
					],
				],
			},
			dell: {
				typed: [
					[
						"Loading hours",
						"The receiving schedule was requested twice.",
						"Ask for the schedule without counting reminders.",
						"Receiving hours outstanding",
						"Missed reminders",
						"When is receiving open?",
					],
					[
						"Visitor hours",
						"We already asked twice for visiting times.",
						"Ask about hours without mentioning prior attempts.",
						"Visiting hours pending",
						"Number of requests",
						"When can visitors come?",
					],
				],
				dictated: [
					[
						"Survey copy",
						"Our survey request has no response.",
						"Uh, ask for a new survey, sorry, a copy of the existing one. My frustration is private.",
						"Existing survey requested",
						"New survey ordered",
						"Could you send the existing survey?",
					],
					[
						"Drawing copy",
						"Our request for the drawings is still open.",
						"Um, ask them to redraw it, wait, just forward the current set. Don't mention my annoyance.",
						"Current drawings requested",
						"New drawings commissioned",
						"Could you forward the current drawings?",
					],
				],
			},
		},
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
		{
			joe: {
				typed: [
					[
						"Plan review",
						"The city logged the revised plans on Monday.",
						"Explain the milestone without predicting approval.",
						"Revisions logged Monday",
						"Permit granted",
					],
					[
						"Inspection filing",
						"The county recorded the inspection request Tuesday.",
						"Share the milestone without implying approval.",
						"Request recorded Tuesday",
						"Inspection passed",
					],
				],
				dictated: [
					[
						"Roof inspection",
						"Inspection deferred for weather.",
						"Uh, tell them it was canceled, wait, postponed. Don't confirm a new date.",
						"Weather delay",
						"New inspection date",
					],
					[
						"Walkthrough delay",
						"A storm pushed back the walkthrough.",
						"Um, say canceled, actually delayed. Do not promise a date.",
						"Storm delay",
						"Rescheduled date",
					],
				],
			},
			dell: {
				typed: [
					[
						"Lease comments",
						"Counsel returned the first round of edits.",
						"Summarize what came back.",
						"First edits received",
						"Lease final",
					],
					[
						"Design notes",
						"The engineer sent initial feedback.",
						"Summarize the response.",
						"Initial feedback received",
						"Design complete",
					],
				],
				dictated: [
					[
						"Permit fee",
						"The fee invoice is in review.",
						"Um, paid, sorry, under review. Keep the budget concern between us.",
						"Invoice under review",
						"Payment or budget concern",
					],
					[
						"Deposit review",
						"Accounting is reviewing the deposit request.",
						"Uh, approved, sorry, still in review. Leave out my cash concern.",
						"Deposit in review",
						"Approval or cash concern",
					],
				],
			},
		},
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
		{
			joe: {
				typed: [
					[
						"Acoustic panels",
						"Two rooms need noise control.",
						"Ask for separate estimates.",
						"Two rooms priced separately",
						"Work authorized",
						"Can you quote each room?",
					],
					[
						"Window shades",
						"Two offices need shades.",
						"Request a quote for each office separately.",
						"Separate office estimates",
						"Installation approved",
						"Could you price each office?",
					],
				],
				dictated: [
					[
						"Door hardware",
						"The drawings call for lever handles.",
						"Um, knobs, scratch that, levers. Ask about lead time. Don't order.",
						"Lever handles specified",
						"Purchase approved",
						"What is the lead time?",
					],
					[
						"Floor tile",
						"The plans specify ceramic tile.",
						"Uh, stone, actually ceramic. Check delivery timing without ordering.",
						"Ceramic tile specified",
						"Order placed",
						"How long is delivery?",
					],
				],
			},
			dell: {
				typed: [
					[
						"Air balance",
						"The test report lacks the north wing.",
						"Request the missing section.",
						"North wing results missing",
						"Test failed",
						"Can you send the north wing results?",
					],
					[
						"Lighting test",
						"The report skips the east corridor.",
						"Ask for the omitted readings.",
						"East corridor readings missing",
						"Lighting failure",
						"Can you send the east corridor readings?",
					],
				],
				dictated: [
					[
						"Site visit",
						"Access requires a building escort.",
						"Uh, book a visit, wait, just ask for two windows. Don't mention the dispute.",
						"Escort required",
						"Dispute or booking",
						"Which two windows work?",
					],
					[
						"Equipment check",
						"A supervisor must accompany visitors.",
						"Um, set a time, scratch that, ask for two options. Leave the disagreement out.",
						"Supervisor required",
						"Appointment or disagreement",
						"What two times are available?",
					],
				],
			},
		},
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
		{
			joe: {
				typed: [
					[
						"Clinic growth",
						"The inquiry mentions a second clinic.",
						"Introduce yourself and ask about timing.",
						"Second clinic under consideration",
						"Signed client",
						"What timing are you considering?",
					],
					[
						"Office growth",
						"The form mentions opening a third office.",
						"Introduce yourself and ask when.",
						"Third office inquiry",
						"Representation agreed",
						"When are you considering opening?",
					],
				],
				dictated: [
					[
						"Training space",
						"The lead needs a training room.",
						"Uh, offer a tour, wait, ask about capacity first. Keep my guess private.",
						"Training space inquiry",
						"Tour scheduled",
						"How many seats do you need?",
					],
					[
						"Meeting room",
						"The inquiry asks about conference space.",
						"Um, offer a showing, actually ask how many people first. Don't include my estimate.",
						"Conference space request",
						"Showing arranged",
						"How many people will attend?",
					],
				],
			},
			dell: {
				typed: [
					[
						"Renewal options",
						"A renewal planning request came in.",
						"Offer to discuss alternatives.",
						"Renewal planning inquiry",
						"Lease expiring this month",
						"Would you like to compare options?",
					],
					[
						"Relocation choices",
						"The lead asked about relocation planning.",
						"Offer to talk through options.",
						"Relocation inquiry",
						"Move scheduled",
						"Would comparing sites help?",
					],
				],
				dictated: [
					[
						"Shared suite",
						"The form asks about sharing a suite.",
						"Um, suggest a partner, sorry, just ask what they need. Don't imply a match.",
						"Shared suite interest",
						"Match available",
						"Which spaces would you share?",
					],
					[
						"Shared reception",
						"The inquiry concerns a shared lobby.",
						"Uh, propose a match, wait, ask about their preferences only. Don't suggest we have someone.",
						"Shared lobby inquiry",
						"Match found",
						"What would you like to share?",
					],
				],
			},
		},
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
		{
			joe: {
				typed: [
					[
						"Opening",
						"Good morning. The walkthrough is Friday.",
						"Remove only the greeting.",
						"Walkthrough Friday",
						"Time set",
					],
					[
						"Salutation",
						"Hello there. The survey arrives Tuesday.",
						"Delete only the greeting.",
						"Survey arrives Tuesday",
						"Arrival time",
					],
				],
				dictated: [
					[
						"One typo",
						"The bid is due Tusday. Please review.",
						"Uh, change the day, sorry, only fix the spelling. Don't change the request.",
						"Bid due Tuesday",
						"New deadline",
					],
					[
						"Spelling",
						"The report is ready Wensday. Please call.",
						"Um, change the date, wait, just correct the spelling. Leave the request alone.",
						"Report ready Wednesday",
						"Date changed",
					],
				],
			},
			dell: {
				typed: [
					[
						"Tighter ask",
						"The sketch is attached. Would you possibly be able to comment?",
						"Shorten only the question.",
						"Sketch attached",
						"Approval required",
						"Any comments?",
					],
					[
						"Short question",
						"The estimate is attached. Would you be able to take a look?",
						"Shorten just the question.",
						"Estimate attached",
						"Approval needed",
						"Can you review?",
					],
				],
				dictated: [
					[
						"Date correction",
						"Access starts in July. Bring your badge.",
						"Um, June, wait, August. Keep the badge line exactly. Don't explain my mistake.",
						"Access starts in August",
						"July start",
					],
					[
						"Month correction",
						"Parking starts in March. Keep the permit visible.",
						"Uh, February, actually April. Keep the permit sentence untouched. Don't mention the error.",
						"Parking starts in April",
						"March start",
					],
				],
			},
		},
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
