type OutreachSource = { label: string; href: string };

export type OutreachFact = {
	kind: "practice" | "registry" | "signal";
	text: string;
	source: OutreachSource;
};

// Contact reports presence only; the address stays with the lead record.
export type OutreachResearch = {
	identity: "npi" | "missing";
	contact: "on_file" | "missing";
	facts: OutreachFact[];
	reason: OutreachFact | null;
};
