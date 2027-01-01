import assert from "node:assert/strict";
import { test } from "node:test";
import state from "../docs/deal-capture-plan-linking/replay-starting-state.json" with {
	type: "json",
};
import {
	attachmentDispositions,
	mailDocumentKind,
} from "./attachment-filing.ts";

const { joe, dell } = state.partners;
const { deal_id } = state.deals.cedar;
const input = {
	mailbox: joe,
	mailboxes: [joe],
	linked_deal_ids: [deal_id],
	filed: state.attachment_filed,
	attachments: state.attachment_list,
};

test("attachments.accepted_link", () => {
	const before = structuredClone(input);
	assert.deepEqual(attachmentDispositions(input), [
		{ attachment_key: "synthetic-attachment-1", disposition: "file", deal_id },
		{
			attachment_key: "synthetic-attachment-2",
			disposition: "reuse_document",
			deal_id,
			document_id: "00000000-0000-4000-8000-0000000000d1",
		},
		{ attachment_key: "synthetic-attachment-3", disposition: "object_missing" },
		{
			attachment_key: "synthetic-attachment-4",
			disposition: "object_mismatch",
		},
	]);
	assert.deepEqual(input, before);
});

test("attachments.other_mailbox", () => {
	assert.deepEqual(
		attachmentDispositions({ ...input, mailbox: dell }),
		input.attachments.map(({ attachment_key }) => ({
			attachment_key,
			disposition: "not_in_mailbox",
		})),
	);
});

test("attachments wait until exactly one distinct deal is linked", () => {
	for (const links of [[], [deal_id, state.deals.birch.deal_id]]) {
		assert.deepEqual(
			attachmentDispositions({ ...input, linked_deal_ids: links }),
			input.attachments.map(({ attachment_key }) => ({
				attachment_key,
				disposition: "waiting_for_link",
			})),
		);
	}
	assert.deepEqual(
		attachmentDispositions({ ...input, linked_deal_ids: [deal_id, deal_id] }),
		attachmentDispositions(input),
	);
});

test("mail filenames take precedence over subject hints and drafts stay unsigned", () => {
	for (const [name, subject, kind] of [
		["Offer_LOI.pdf", "Lease", "loi"],
		["Executed-Lease.pdf", "", "lease"],
		["Lease_Amendment.pdf", "", "amendment"],
		[
			"Signed_Representation-Agreement.pdf",
			"",
			"signed_representation_agreement",
		],
		[
			"Draft Representation Agreement.pdf",
			"Signed",
			"representation_agreement",
		],
		["Scan.pdf", "Executed PSA", "purchase_agreement"],
		["Plan.pdf", "Floor plan", "floor_plan"],
		["Proposal.pdf", "", "proposal"],
		["Misc.pdf", "", "other"],
	] as const)
		assert.equal(mailDocumentKind(name, subject), kind, name);
});
