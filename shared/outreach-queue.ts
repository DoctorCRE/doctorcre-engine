type OutreachSource = { label: string; href: string };

export type OutreachFact = {
	kind: "practice" | "signal";
	text: string;
	source: OutreachSource;
};

// Identity and contact report presence only; the NPI and address stay with the lead record.
export type OutreachResearch = {
	identity: "npi" | "missing";
	contact: "on_file" | "missing";
	facts: OutreachFact[];
	reason: OutreachFact | null;
};
