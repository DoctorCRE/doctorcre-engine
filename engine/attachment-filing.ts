import { documentKindFromName } from "../shared/document-intake.ts";

export function attachmentKind(value: string) {
	const text = value.toLowerCase().replace(/[^a-z0-9]+/g, " ");
	if (/\b(?:representation|rep) agreement\b/.test(text))
		return /\b(?:signed|executed)\b/.test(text) &&
			!/\b(?:draft|unsigned|not signed|not executed)\b/.test(text)
			? "signed_representation_agreement"
			: "representation_agreement";
	if (/\b(?:psa|purchase (?:and sale )?agreement)\b/.test(text))
		return "purchase_agreement";
	if (/\bfloor ?plan\b/.test(text)) return "floor_plan";
	if (/\bproposal\b/.test(text)) return "proposal";
	return documentKindFromName(text);
}

export function mailDocumentKind(name: string, subject: string) {
	const kind = attachmentKind(name);
	return kind === "other" ? attachmentKind(subject) : kind;
}

type ObjectFacts = { sha256: string; bytes: number; content_type: string };
type Attachment = ObjectFacts & {
	attachment_key: string;
	object: ObjectFacts | null;
};

type AttachmentInput = {
	mailbox: string;
	mailboxes: string[];
	linked_deal_ids: string[];
	filed: { deal_id: string; sha256: string; document_id: string }[];
	attachments: Attachment[];
};
type Disposition =
	| { attachment_key: string; disposition: "file"; deal_id: string }
	| {
			attachment_key: string;
			disposition: "reuse_document";
			deal_id: string;
			document_id: string;
	  }
	| {
			attachment_key: string;
			disposition:
				| "not_in_mailbox"
				| "waiting_for_link"
				| "object_missing"
				| "object_mismatch";
	  };

export function acceptedAttachmentDeal(linked_deal_ids: string[]) {
	const [deal, another] = new Set(linked_deal_ids);
	return another === undefined ? deal : undefined;
}

export function objectDiscrepancy(
	expected: ObjectFacts,
	stored: ObjectFacts | null,
) {
	if (!stored) return "object_missing";
	if (
		expected.sha256 !== stored.sha256 ||
		expected.bytes !== stored.bytes ||
		expected.content_type !== stored.content_type
	)
		return "object_mismatch";
}

export function attachmentDispositions(input: AttachmentInput): Disposition[] {
	const inMailbox = input.mailboxes.includes(input.mailbox);
	const deal_id = acceptedAttachmentDeal(input.linked_deal_ids);
	return input.attachments.map(({ attachment_key, object, ...expected }) => {
		if (!inMailbox) return { attachment_key, disposition: "not_in_mailbox" };
		if (deal_id === undefined)
			return { attachment_key, disposition: "waiting_for_link" };
		const discrepancy = objectDiscrepancy(expected, object);
		if (discrepancy) return { attachment_key, disposition: discrepancy };
		const prior = input.filed.find(
			(row) => row.deal_id === deal_id && row.sha256 === expected.sha256,
		);
		return prior
			? {
					attachment_key,
					disposition: "reuse_document",
					deal_id,
					document_id: prior.document_id,
				}
			: { attachment_key, disposition: "file", deal_id };
	});
}
