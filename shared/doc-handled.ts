type MailLinkEffect = { kind: "mail_link"; change_id: string };
type VendorFactsEffect = { kind: "vendor_facts"; source_activity_id: string };
type CallEffect = {
	kind: "call_effect";
	source_session_id: string;
	effect_key: string;
};
type PlaybookStepEffect = { kind: "playbook_step"; id: string };

export type HandledEffect =
	| MailLinkEffect
	| VendorFactsEffect
	| CallEffect
	| PlaybookStepEffect;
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

export type HandledItem =
	| HandledMail
	| HandledVendorFacts
	| HandledCall
	| HandledPlaybookStep;
export type HandledHomeNote = {
	conversation_id: string;
	turn_id: string;
	time: string;
	text: string;
	source_href: string | null;
};
export type DocHandled = {
	day: string;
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
