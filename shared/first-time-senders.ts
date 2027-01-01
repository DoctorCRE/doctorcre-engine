/** An email from a sender no record knows, private to the partner whose mailbox received it. */
export type FirstTimeSenderEmail = {
	message_id: string;
	sender: string;
	sender_name: string | null;
	subject: string;
	preview: string;
	received_at: string;
};

/** The emails from new senders recorded in the last seven Central days and still waiting on the partner. */
export type FirstTimeSenders = {
	day: string;
	count: number;
	items: FirstTimeSenderEmail[];
};

export type NotOursRequest = { idempotency_key: string; message_id: string };
export type StartLeadRequest = NotOursRequest & { name: string };

export type FirstTimeSenderReceipt = {
	message_id: string;
	sender: string;
	state: "kept" | "not_ours";
	party_id: string | null;
};
