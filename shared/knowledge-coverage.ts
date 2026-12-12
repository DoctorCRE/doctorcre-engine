export type KnowledgeCoverage = {
	day: string;
	topics: {
		topic: string;
		label: string;
		live: number;
		reference: number;
		expired: number;
		unreviewed: number;
	}[];
	branches: {
		deal_kind: string;
		selector: string;
		version: number | null;
		steps: number;
		gates: number;
		no_instructions: string[];
		missing_templates: string[];
	}[];
	documents: number;
	email_keys: number;
	incomplete_email: string[];
};
