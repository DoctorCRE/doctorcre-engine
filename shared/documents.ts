export type DocumentText = { pages: string[] };

export type DocumentExtraction = DocumentText & {
	document_id: string;
	content_hash: string;
	extraction_id: string | null;
};

export type DocumentTextRequest = {
	extraction: { id: string | null } | undefined;
};

export type FiledDocumentReceipt<Kind extends "deal" | "lead"> = {
	document_id: string;
} & Record<`${Kind}_id`, string | null>;

export type ClauseAnchor = {
	document_id: string;
	content_hash: string;
	extraction_id: string;
	page: number;
	start: number;
	end: number;
	quote: string;
};

export type DocumentClauseContext = {
	kind: "deal";
	id: string;
	clause: ClauseAnchor;
};
