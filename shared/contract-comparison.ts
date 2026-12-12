export type ContractSource = {
	label: string;
	document_id: string | null;
	extraction_id: string | null;
};

export type ContractEvidence = ContractSource & {
	page: number | null;
	quote: string | null;
};

export type ContractFinding = {
	id: string;
	clause: string;
	status: "changed" | "omitted" | "added";
	impact: string;
	evidence: ContractEvidence[];
	resolution: string | null;
};

export type ContractComparison = {
	offer_id: string;
	round: number;
	draft: ContractSource;
	can_resolve: boolean;
	findings: ContractFinding[];
	unreadable: (ContractSource & {
		page: number | null;
		status: "unreadable";
	})[];
	questions: string[];
	transmittal: string;
};

export type ClauseResolution = {
	idempotency_key: string;
	extraction_id: string;
	resolution: string;
};
