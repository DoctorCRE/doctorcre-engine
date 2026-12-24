import type { Partner } from "./directory.ts";

// Days are Central calendar days.
type PartnerSnapshotEvent =
	| { kind: "phase"; phase: string; on: string }
	| {
			kind: "opened" | "step" | "document" | "email" | "meeting" | "call";
			on: string;
	  };

type PartnerSnapshotDeal = {
	deal_id: string;
	name: string;
	owner: Partner | null;
	phase: string | null;
	// Null when nothing dated happened in the last 7 days.
	latest_event: PartnerSnapshotEvent | null;
	quiet: boolean;
	next_step: { what: string; due_on: string | null } | null;
};

type PartnerSnapshotDate = {
	id: string;
	deal_id: string;
	deal_name: string;
	label: string;
	due_on: string;
};

type PartnerSnapshotFee = {
	id: string;
	deal_id: string;
	deal_name: string;
	status: "expected" | "payment_due" | "overdue";
	amount: string;
	due_on: string;
};

type UnpaidInvoice = {
	id: string;
	deal_id: string;
	deal_name: string;
	amount: string | null;
	days_open: number;
};

export type PartnerSnapshot = {
	week_of: string;
	observed_at: string;
	deals: PartnerSnapshotDeal[];
	critical_dates: PartnerSnapshotDate[];
	fees: PartnerSnapshotFee[];
	unpaid_invoices?: UnpaidInvoice[] | undefined;
};
