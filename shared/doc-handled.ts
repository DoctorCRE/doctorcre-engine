type MailLinkEffect = { kind: "mail_link"; change_id: string };
type VendorFactsEffect = { kind: "vendor_facts"; source_activity_id: string };
type CallEffect = {
	kind: "call_effect";
	source_session_id: string;
	effect_key: string;
};
type PlaybookStepEffect = { kind: "playbook_step"; id: string };
type DealFactEffect = { kind: "deal_fact"; id: string };
type DealContactEffect = { kind: "deal_contact"; id: string };

export const dealFactFields = [
	"kind",
	"reason",
	"market_id",
	"closed_value",
] as const;
type DealFactField = (typeof dealFactFields)[number];

// The roles a filed email can prove, by their slug in `role`. A client or a vendor record stays a partner's decision.
export const dealContactRoles = [
	"listing_agent",
	"attorney",
	"lender",
	"property_owner",
	"landlord_rep",
	"developer",
	"client_contact",
] as const;
export type DealContactRole = (typeof dealContactRoles)[number];

export type HandledEffect =
	| MailLinkEffect
	| VendorFactsEffect
	| CallEffect
	| PlaybookStepEffect
	| DealFactEffect
	| DealContactEffect;
export type HandledState = "applied" | "undone" | "changed";

type HandledUpdate = {
	time: string;
	subject: string;
	source: { activity_id: string; href: string };
	state: HandledState;
};

export type HandledMail = HandledUpdate & {
	effect: MailLinkEffect;
	destination: { deal_id: string; name: string };
	reason: "conversation" | "compound" | "client" | "studio" | "judgment";
};

export type HandledVendorFacts = HandledUpdate & {
	effect: VendorFactsEffect;
	destinations: { vendor_id: string; name: string }[];
	reason: "vendor_facts";
};

export type HandledCall = HandledUpdate & {
	effect: CallEffect;
	destination: { deal_id: string; name: string };
	reason: "log_call" | "phase_move" | "next_step";
};

export type HandledPlaybookStep = Omit<HandledUpdate, "source"> & {
	effect: PlaybookStepEffect;
	destination: { deal_id: string; name: string };
	todo_key: string;
	result_summary: string;
	source: { activity_id: string | null; href: string };
	reason: "playbook_step";
};

export type HandledDealFact = Omit<HandledUpdate, "source"> & {
	effect: DealFactEffect;
	destination: { deal_id: string; name: string };
	field_name: DealFactField;
	display_value: string;
	evidence_summary: string;
	source: { activity_id: string | null; href: string };
	reason: "deal_fact";
};

export type HandledDealContact = Omit<HandledUpdate, "source"> & {
	effect: DealContactEffect;
	destination: { deal_id: string; name: string };
	contact_name: string;
	role: DealContactRole;
	created: boolean;
	evidence_summary: string;
	/** Records an Undo left in place, because they were there before, changed since or used elsewhere. */
	remains: string[];
	source: { activity_id: string; href: string };
	reason: "deal_contact";
};

export type HandledItem =
	| HandledMail
	| HandledVendorFacts
	| HandledCall
	| HandledPlaybookStep
	| HandledDealFact
	| HandledDealContact;
export type HandledHomeNote = {
	conversation_id: string;
	turn_id: string;
	time: string;
	text: string;
	source_href: string | null;
};
export type DocHandled = {
	day: string;
	since?: string;
	count: number;
	items: HandledItem[];
	home_notes?: HandledHomeNote[];
};

export type UndoHandled = { idempotency_key: string; effect: HandledEffect };
export type HandledReceipt = {
	effect: HandledEffect;
	state: "undone";
	replayed?: true;
};
