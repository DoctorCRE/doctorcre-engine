type MailLinkEffect = { kind: "mail_link"; change_id: string };

export type HandledMail = {
	effect: MailLinkEffect;
	time: string;
	subject: string;
	destination: { deal_id: string; name: string };
	reason: "conversation" | "compound" | "client" | "studio" | "judgment";
	source: { activity_id: string; href: string };
	state: "applied" | "undone" | "changed";
};

export type DocHandled = { day: string; count: number; items: HandledMail[] };
export type UndoHandledMail = {
	idempotency_key: string;
	effect: MailLinkEffect;
};
export type HandledMailReceipt = {
	effect: MailLinkEffect;
	state: "undone";
	replayed?: true;
};
