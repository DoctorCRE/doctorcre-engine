import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import type { ContractComparison } from "../../shared/contract-comparison.ts";
import { docRoutes } from "../doc.ts";
import { type NextSaveEnv, userStamp } from "../next-door.ts";
import { copyTest, readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, save, request, writerUrl, readerUrl } = doorTest();
const joeId = randomUUID();
const dellId = randomUUID();
const dealId = randomUUID();
const otherDealId = randomUUID();
const attorneyId = randomUUID();
const blockedAttorneyId = randomUUID();
const privateEmailId = randomUUID();
const leadId = randomUUID();
const docId = randomUUID();
const otherDealDocId = randomUUID();
const privateAttachmentId = randomUUID();
const leadDocId = randomUUID();
const firstExtractionId = randomUUID();
const secondExtractionId = randomUUID();
const unavailableExtractionId = randomUUID();
const otherDealExtractionId = randomUUID();

const joe = { user: "joe" };
const dell = { user: "dell" };
const docHash = "a".repeat(64);
const otherHash = "b".repeat(64);
const page1Original =
	"Section 1: Base rent is $42/SF.\nSection 2: Option notice is 180 days.";
const page2Original = "Clause 📄 TI allowance is $55/SF for 🦷 dental suite.";
const page1Shifted =
	"COVER HEADER SHIFT\nSection 1: Base rent is $42/SF.\nSection 2: Option notice is 180 days.";
const page2Shifted =
	"SHIFTED PREFIX Clause 📄 TI allowance is $55/SF for 🦷 dental suite.";

const key = () => ({ idempotency_key: randomUUID() });

// Minimal Doc mount for reading, editing, and approving the D-D3 draft card.
const docApp = new Hono<NextSaveEnv>()
	.use("/api/engine/doc/*", async (c, next) => {
		const slug = c.req.header("x-test-partner") ?? "joe";
		c.set("partner", { slug, display: slug });
		await next();
	})
	.use("/api/engine/doc/*", userStamp)
	.route("/api/engine/doc", docRoutes());

async function docRequest(
	partner: string,
	path: string,
	init: RequestInit = {},
) {
	return docApp.request(
		`https://engine.example.test/api/engine/doc${path}`,
		{
			...init,
			headers: { "x-test-partner": partner, ...init.headers },
		},
		{
			DATABASE_WRITER: { connectionString: writerUrl },
			DATABASE: { connectionString: readerUrl },
		},
	);
}

before(async () => {
	await setup();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into role (slug, label, category_of) values
			('client', 'Client', null),
			('lead', 'Lead', null),
			('vendor', 'Vendor', null),
			('attorney', 'Attorney', 'vendor');
		insert into stage (role, slug, label) values ('lead', 'new', 'New');
		insert into document_kind (slug, label) values ('loi', 'LOI'), ('other', 'Other');
		insert into party (id, kind, name) values
			('${joeId}', 'person', 'Joe Example'),
			('${dellId}', 'person', 'Dell Example'),
			('${attorneyId}', 'person', 'Example Counsel'),
			('${blockedAttorneyId}', 'person', 'Blocked Counsel');
		insert into party (id, kind, name, how_found) values
			('${leadId}', 'person', 'Example Lead', 'referral');
		insert into app_user (id, slug, is_account_partner) values ('${joeId}', 'joe', true), ('${dellId}', 'dell', true);
		insert into party_role (party_id, role, stage) values ('${leadId}', 'lead', 'new');
		insert into party_role (party_id, role) values
			('${attorneyId}', 'vendor'), ('${attorneyId}', 'attorney'),
			('${blockedAttorneyId}', 'vendor'), ('${blockedAttorneyId}', 'attorney');
		insert into party_email (party_id, address, label, is_primary) values
			('${attorneyId}', 'counsel@example.com', 'work', true),
			('${blockedAttorneyId}', 'blocked@example.com', 'work', true);
		insert into do_not_contact (party_id, reason) values
			('${blockedAttorneyId}', 'Client asked not to email');
		insert into deal (id, name, owner_user_id) values
			('${dealId}', 'Example Dental Lease', '${joeId}'),
			('${otherDealId}', 'Other Example Deal', '${dellId}');
		insert into deal_party (deal_id, party_id, role) values
			('${dealId}', '${attorneyId}', 'attorney'),
			('${dealId}', '${blockedAttorneyId}', 'attorney');
		insert into document (id, deal_id, name, r2_key, r2_bucket, content_type, sha256, bytes, kind) values
			('${docId}', '${dealId}', 'Draft-LOI.pdf', 'sha256/${docHash}', 'deal_documents', 'application/pdf', '${docHash}', 100, 'loi'),
			('${otherDealDocId}', '${otherDealId}', 'Other-LOI.pdf', 'sha256/${otherHash}', 'deal_documents', 'application/pdf', '${otherHash}', 100, 'loi');
		insert into document (id, name, r2_key, r2_bucket, content_type, sha256, bytes) values
			('${privateAttachmentId}', 'Private-Attachment.pdf', 'example/private', 'deal_documents', 'application/pdf', '${"c".repeat(64)}', 50),
			('${leadDocId}', 'Lead-LOI.pdf', 'example/lead', 'deal_documents', 'application/pdf', '${"d".repeat(64)}', 50);
		insert into lead_document (document_id, lead_id, kind) values ('${leadDocId}', '${leadId}', 'loi');
		insert into activity (id, kind, happened_at, summary) values
			('${privateEmailId}', 'email', '2026-01-01T12:00:00Z', 'Private thread');
		insert into email (activity_id, message_id, sender, subject, body) values
			('${privateEmailId}', '<private@example.com>', 'outside@example.com', 'Private', 'Private body');
		insert into email_mailbox (activity_id, user_id) values ('${privateEmailId}', '${joeId}');
		insert into activity_about (activity_id, party_id) values ('${privateEmailId}', '${leadId}');
		insert into email_document (email_activity_id, document_id) values ('${privateEmailId}', '${privateAttachmentId}');
		insert into document_extraction
			(id, document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages)
		values
			('${unavailableExtractionId}', '${docId}', '${dealId}', '2026-01-01T10:00:00Z', 'text_layer', 'v0', 'page-text.v1',
				'unavailable', '{}'),
			('${otherDealExtractionId}', '${otherDealDocId}', '${otherDealId}', '2026-01-02T10:00:00Z', 'text_layer', 'v1', 'page-text.v1',
				'produced', array['Other deal clause text']);`);
	await db.query(
		`insert into document_extraction
			(id, document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages)
		values ($1, $2, $3, '2026-01-02T10:00:00Z', 'text_layer', 'v1', 'page-text.v1', 'produced', array[$4::text, $5::text])`,
		[firstExtractionId, docId, dealId, page1Original, page2Original],
	);
	await db.query("commit");
});

after(async () => {
	await db.query("rollback").catch(() => undefined);
	await cleanup();
});

const commentsPath = `deals/${dealId}/documents/${docId}/comments`;
const notesPath = `deals/${dealId}/documents/${docId}/notes`;
const emailDraftPath = `deals/${dealId}/document-comments/email-draft`;

test("two comments on distinct clauses are shared with both partners, editable and removable only by their author, and reopen the original extraction after re-extraction with shifted text", async () => {
	const quote1 = "Base rent is $42/SF.";
	const start1 = page1Original.indexOf(quote1);
	const end1 = start1 + quote1.length;

	const quote2 = "Clause 📄 TI allowance is $55/SF for 🦷";
	const start2 = page2Original.indexOf(quote2);
	const end2 = start2 + quote2.length;

	const create1Args = {
		...key(),
		content_hash: docHash,
		extraction_id: firstExtractionId,
		page: 1,
		start: start1,
		end: end1,
		quote: quote1,
		comment: "Push for $38/SF base rent.",
	};
	const [status1, comment1] = await save(joe, commentsPath, create1Args);
	assert.equal(status1, 201);
	assert.equal(comment1.revision, 1);
	assert.equal(comment1.extraction_id, firstExtractionId);
	assert.equal(comment1.quote, quote1);
	assert.equal(comment1.author_user_id, joeId);
	assert.equal(comment1.can_edit, true);
	assert.equal(comment1.can_delete, true);
	assert.equal(
		comment1.open_text_href,
		`/api/engine/deals/${dealId}/documents/${docId}/text?extraction_id=${firstExtractionId}`,
	);

	// Same-key replay returns original comment without creating a duplicate.
	const [replayStatus, replayed] = await save(joe, commentsPath, create1Args);
	assert.equal(replayStatus, 201);
	assert.equal(replayed.replayed, true);
	assert.equal(replayed.id, comment1.id);

	// Dell adds a second comment on a distinct clause containing astral UTF-16 characters.
	const [status2, comment2] = await save(dell, commentsPath, {
		...key(),
		content_hash: docHash,
		extraction_id: firstExtractionId,
		page: 2,
		start: start2,
		end: end2,
		quote: quote2,
		comment: "Confirm $60/SF TI for dental buildout.",
	});
	assert.equal(status2, 201);
	assert.equal(comment2.author_user_id, dellId);
	assert.equal(comment2.start, start2);
	assert.equal(comment2.end, end2);
	assert.equal(comment2.quote, quote2);

	// Both partners see both comments, with author-only edit/delete flags and suggested eligible attorney (excluding DNC-held attorney).
	const [joeListStatus, joeList] = await save(joe, commentsPath, {}, "GET");
	assert.equal(joeListStatus, 200);
	assert.deepEqual(joeList.suggested_recipients, [
		{
			party_id: attorneyId,
			name: "Example Counsel",
			role: "attorney",
			email: "counsel@example.com",
		},
	]);
	assert.equal((joeList.comments as unknown[]).length, 2);
	const [joeView1, joeView2] = joeList.comments as Record<string, unknown>[];
	assert.equal(joeView1?.can_edit, true);
	assert.equal(joeView1?.can_delete, true);
	assert.equal(joeView2?.can_edit, false);
	assert.equal(joeView2?.can_delete, false);

	const [dellListStatus, dellList] = await save(dell, commentsPath, {}, "GET");
	assert.equal(dellListStatus, 200);
	const [dellView1, dellView2] = dellList.comments as Record<string, unknown>[];
	assert.equal(dellView1?.can_edit, false);
	assert.equal(dellView1?.can_delete, false);
	assert.equal(dellView2?.can_edit, true);
	assert.equal(dellView2?.can_delete, true);

	// Non-author (Dell) cannot edit or delete Joe's comment.
	const [forbidEdit] = await save(dell, `${commentsPath}/${comment1.id}/edit`, {
		...key(),
		revision: 1,
		comment: "Unauthorized edit",
	});
	assert.equal(forbidEdit, 403);
	const [forbidDelete] = await save(
		dell,
		`${commentsPath}/${comment1.id}/delete`,
		{
			...key(),
			revision: 1,
		},
	);
	assert.equal(forbidDelete, 403);

	// Author (Joe) can edit his comment; revision increments and stale revision is refused.
	const [editStatus, edited1] = await save(
		joe,
		`${commentsPath}/${comment1.id}/edit`,
		{
			...key(),
			revision: 1,
			comment: "Push for $39/SF base rent with 3% cap.",
		},
	);
	assert.equal(editStatus, 200);
	assert.equal(edited1.revision, 2);
	assert.equal(edited1.comment, "Push for $39/SF base rent with 3% cap.");
	const [staleEdit] = await save(joe, `${commentsPath}/${comment1.id}/edit`, {
		...key(),
		revision: 1,
		comment: "Stale write",
	});
	assert.equal(staleEdit, 409);

	// File a Note from Joe's comment and check Activity citation.
	const [noteStatus, filedNote] = await save(joe, notesPath, {
		...key(),
		comment_id: comment1.id,
		revision: 2,
		text: "Flagged base rent clause for landlord call.",
	});
	assert.equal(noteStatus, 201);
	assert.equal(
		filedNote.summary,
		"Flagged base rent clause for landlord call.",
	);
	assert.deepEqual(filedNote.citation, {
		activity_id: filedNote.activity_id,
		deal_id: dealId,
		document_id: docId,
		document_name: "Draft-LOI.pdf",
		content_hash: docHash,
		extraction_id: firstExtractionId,
		comment_id: comment1.id,
		page: 1,
		start: start1,
		end: end1,
		quote: quote1,
		open_text_href: `/api/engine/deals/${dealId}/documents/${docId}/text?extraction_id=${firstExtractionId}`,
		available: true,
	});

	// Produce a second extraction of the same PDF with shifted text.
	await db.query("begin; set local engine.job = 'old_system';");
	await db.query(
		`insert into document_extraction
			(id, document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages)
		values
			($1, $2, $3, '2026-01-10T10:00:00Z', 'text_layer', 'v2', 'page-text.v1', 'produced', array[$4::text, $5::text])`,
		[secondExtractionId, docId, dealId, page1Shifted, page2Shifted],
	);
	await db.query("commit");

	// Newest extraction read now returns secondExtractionId, while both comments and the Activity note STILL reopen firstExtractionId.
	const latestTextRes = await request(
		joe,
		`deals/${dealId}/documents/${docId}/text?include_extraction=true`,
		{},
		{ DEALS_READ_SCHEMA: "next" },
	);
	assert.equal(latestTextRes.status, 200);
	const latestText = (await latestTextRes.json()) as {
		extraction_id: string;
		pages: string[];
	};
	assert.equal(latestText.extraction_id, secondExtractionId);

	const [afterReextractStatus, afterReextract] = await save(
		joe,
		commentsPath,
		{},
		"GET",
	);
	assert.equal(afterReextractStatus, 200);
	for (const item of afterReextract.comments as Record<string, unknown>[]) {
		assert.equal(item.extraction_id, firstExtractionId);
		assert.equal(item.available, true);
		const reopenRes = await request(
			joe,
			String(item.open_text_href),
			{},
			{ DEALS_READ_SCHEMA: "next" },
		);
		assert.equal(reopenRes.status, 200);
		const reopened = (await reopenRes.json()) as {
			extraction_id: string;
			pages: string[];
		};
		assert.equal(reopened.extraction_id, firstExtractionId);
		const pageText = reopened.pages[Number(item.page) - 1] ?? "";
		assert.equal(
			pageText.slice(Number(item.start), Number(item.end)),
			item.quote,
		);
	}

	const [citeStatus, citationRead] = await save(
		dell,
		`deals/${dealId}/activities/${filedNote.activity_id}/citation`,
		{},
		"GET",
	);
	assert.equal(citeStatus, 200);
	assert.equal(citationRead.extraction_id, firstExtractionId);
	assert.equal(citationRead.quote, quote1);
	assert.equal(citationRead.available, true);

	// Prepare ONE pending email draft from selected comment revisions.
	// Stale comment revision is refused.
	const [staleDraftStatus] = await save(joe, emailDraftPath, {
		...key(),
		comments: [
			{ id: comment1.id, revision: 1 },
			{ id: comment2.id, revision: 1 },
		],
		recipients: ["counsel@example.com"],
	});
	assert.equal(staleDraftStatus, 409);

	// Blocked (DNC) recipient is refused.
	const [blockedDraftStatus, blockedDraftBody] = await save(
		joe,
		emailDraftPath,
		{
			...key(),
			comments: [
				{ id: comment1.id, revision: 2 },
				{ id: comment2.id, revision: 1 },
			],
			recipients: ["blocked@example.com"],
		},
	);
	assert.equal(blockedDraftStatus, 409);
	assert.equal(blockedDraftBody.reason, "recipient_blocked");

	// Valid prepare with exact comment revisions and default suggested attorney creates ONE pending draft in Joe's mailbox.
	const prepareArgs = {
		...key(),
		comments: [
			{ id: comment1.id, revision: 2 },
			{ id: comment2.id, revision: 1 },
		],
	};
	const [draftStatus, draft] = await save(joe, emailDraftPath, prepareArgs);
	assert.equal(draftStatus, 201);
	assert.equal(draft.state, "pending");
	assert.equal(draft.approved, false);
	assert.equal(draft.version, 1);
	assert.equal(draft.mailbox_user_id, joeId);
	assert.deepEqual(draft.target, { kind: "deal", id: dealId });
	assert.deepEqual(draft.recipients, ["counsel@example.com"]);
	assert.equal(
		draft.review_href,
		`/api/engine/doc/email-drafts/${draft.draft_id}`,
	);
	assert.equal((draft.comments as unknown[]).length, 2);
	assert.equal((draft.comments as Record<string, unknown>[])[0]?.revision, 2);
	assert.equal((draft.comments as Record<string, unknown>[])[1]?.revision, 1);

	// Same-key replay returns original draft without creating another.
	const [draftReplayStatus, draftReplayed] = await save(
		joe,
		emailDraftPath,
		prepareArgs,
	);
	assert.equal(draftReplayStatus, 201);
	assert.equal(draftReplayed.replayed, true);
	assert.equal(draftReplayed.draft_id, draft.draft_id);

	// ZERO dispatch before partner approval!
	const [releasesBeforeStatus, releasesBefore] = await save(
		{ job: "mail_capture", for_user: "joe" },
		"doc-email-releases",
		{},
		"GET",
	);
	assert.equal(releasesBeforeStatus, 200);
	assert.deepEqual(releasesBefore.releases, []);

	// Draft is private to Joe's mailbox: Dell cannot read or approve it.
	const dellReadDraft = await docRequest(
		"dell",
		`/email-drafts/${draft.draft_id}`,
	);
	assert.equal(dellReadDraft.status, 404);

	// Joe can read his pending draft card, edit it, and approve it via the D-D3 seam.
	const joeReadDraft = await docRequest(
		"joe",
		`/email-drafts/${draft.draft_id}`,
	);
	assert.equal(joeReadDraft.status, 200);
	const card = (await joeReadDraft.json()) as {
		id: string;
		mailbox_user_id: string;
		approved: boolean;
		copies: unknown[];
		comments: unknown[];
		recipients: string[];
		subject: string;
		body: string;
	};
	assert.equal(card.id, draft.draft_id);
	assert.equal(card.mailbox_user_id, joeId);
	assert.equal(card.approved, false);
	assert.deepEqual(card.copies, []);
	assert.equal(card.comments.length, 2);

	const validConversationRes = await docRequest(
		"joe",
		`/conversations/${draft.conversation_id}`,
	);
	assert.equal(validConversationRes.status, 200);
	const validConversation = (await validConversationRes.json()) as {
		turns: Array<{
			context: { comments: Array<{ available?: boolean; quote?: string }> };
			answer: { proposal: { subject?: string; body?: string } };
			email_draft: { subject?: string; body?: string };
		}>;
	};
	assert.equal(
		validConversation.turns[0]?.context.comments[0]?.available,
		true,
	);
	assert.equal(validConversation.turns[0]?.context.comments[0]?.quote, quote1);
	assert.equal(validConversation.turns[0]?.email_draft.subject, card.subject);
	assert.equal(validConversation.turns[0]?.answer.proposal.body, card.body);

	const editedSubject = `${card.subject} (reviewed)`;
	const editValidRes = await docRequest(
		"joe",
		`/email-drafts/${draft.draft_id}/edit`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				version: 1,
				subject: editedSubject,
			}),
		},
	);
	assert.equal(editValidRes.status, 200);

	const approveRes = await docRequest(
		"joe",
		`/email-drafts/${draft.draft_id}/approval`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				version: 2,
				recipients: card.recipients,
				subject: editedSubject,
				body: card.body,
			}),
		},
	);
	assert.equal(approveRes.status, 200);
	const approvedCard = (await approveRes.json()) as {
		approved: boolean;
		copies: Array<{ draft_id: string; version: number }>;
	};
	assert.equal(approvedCard.approved, true);
	assert.equal(approvedCard.copies.length, 1);

	const [releasesAfterStatus, releasesAfter] = await save(
		{ job: "mail_capture", for_user: "joe" },
		"doc-email-releases",
		{},
		"GET",
	);
	assert.equal(releasesAfterStatus, 200);
	assert.equal((releasesAfter.releases as unknown[]).length, 1);

	const validCopy = approvedCard.copies[0];
	assert.ok(validCopy);
	const [validClaimStatus, validClaim] = await save(
		{ job: "mail_capture", for_user: "joe" },
		`reply-drafts/${validCopy.draft_id}/claim`,
		{ ...key(), version: validCopy.version },
	);
	assert.equal(validClaimStatus, 200);
	const [validDispatchStatus, validDispatch] = await save(
		{ job: "mail_capture", for_user: "joe" },
		`reply-drafts/${validCopy.draft_id}/dispatch`,
		{
			...key(),
			version: validCopy.version,
			attempt_id: randomUUID(),
			claim_token: validClaim.claim_token,
			manifest_sha256: validClaim.manifest_sha256,
		},
	);
	assert.equal(validDispatchStatus, 200);
	assert.equal(validDispatch.granted, true);

	// Per Q19: comments stay intact on the document after preparing and approving the email.
	const [stillThereStatus, stillThere] = await save(
		joe,
		commentsPath,
		{},
		"GET",
	);
	assert.equal(stillThereStatus, 200);
	assert.equal((stillThere.comments as unknown[]).length, 2);

	// Author (Dell) can delete her own comment; Activity citation on Joe's comment stays intact if Joe deletes his too.
	const [del2Status] = await save(
		dell,
		`${commentsPath}/${comment2.id}/delete`,
		{
			...key(),
			revision: 1,
		},
	);
	assert.equal(del2Status, 200);
	const [del1Status] = await save(
		joe,
		`${commentsPath}/${comment1.id}/delete`,
		{
			...key(),
			revision: 2,
		},
	);
	assert.equal(del1Status, 200);
	const [afterDeleteStatus, afterDelete] = await save(
		joe,
		commentsPath,
		{},
		"GET",
	);
	assert.equal(afterDeleteStatus, 200);
	assert.deepEqual(afterDelete.comments, []);

	// Filed Activity note citation survives comment deletion.
	const [survivingCiteStatus, survivingCite] = await save(
		joe,
		`deals/${dealId}/activities/${filedNote.activity_id}/citation`,
		{},
		"GET",
	);
	assert.equal(survivingCiteStatus, 200);
	assert.equal(survivingCite.quote, quote1);
	assert.equal(survivingCite.comment_id, null);

	// Direct Note from a clause selection (without an existing comment) and deal citation list read.
	const [directNoteStatus, directNote] = await save(joe, notesPath, {
		...key(),
		content_hash: docHash,
		extraction_id: firstExtractionId,
		page: 2,
		start: start2,
		end: end2,
		quote: quote2,
	});
	assert.equal(directNoteStatus, 201);
	assert.equal(directNote.summary, "Note on Draft-LOI.pdf (page 2)");
	const [allCitesStatus, allCites] = await save(
		dell,
		`deals/${dealId}/document-citations`,
		{},
		"GET",
	);
	assert.equal(allCitesStatus, 200);
	const citationList = allCites.citations as Record<string, unknown>[];
	assert.ok(
		citationList.some(
			(item) =>
				item.activity_id === directNote.activity_id &&
				item.extraction_id === firstExtractionId &&
				item.quote === quote2,
		),
	);
});

test("rejects mismatched extraction, hash, range, split UTF-16 surrogate pairs, private sources, and revoked access", async () => {
	const emojiStart = page2Original.indexOf("📄");
	// Splitting the surrogate pair at end (emojiStart + 1) or start (emojiStart + 1) must be rejected.
	const [splitEndStatus, splitEndBody] = await save(joe, commentsPath, {
		...key(),
		content_hash: docHash,
		extraction_id: firstExtractionId,
		page: 2,
		start: 0,
		end: emojiStart + 1,
		quote: page2Original.slice(0, emojiStart + 1),
		comment: "Split surrogate end",
	});
	assert.equal(splitEndStatus, 400);
	assert.equal(splitEndBody.error, "invalid_field_value");

	const [splitStartStatus, splitStartBody] = await save(joe, commentsPath, {
		...key(),
		content_hash: docHash,
		extraction_id: firstExtractionId,
		page: 2,
		start: emojiStart + 1,
		end: emojiStart + 10,
		quote: " TI allow",
		comment: "Split surrogate start",
	});
	assert.equal(splitStartStatus, 422);
	assert.equal(splitStartBody.error, "invalid_field_value");
	assert.deepEqual(splitStartBody.fields, ["start", "end"]);

	// Mismatched hash, unavailable extraction, other deal's extraction, and mismatched quote are rejected.
	const [badHash] = await save(joe, commentsPath, {
		...key(),
		content_hash: otherHash,
		extraction_id: firstExtractionId,
		page: 1,
		start: 0,
		end: 9,
		quote: "Section 1",
		comment: "Wrong hash",
	});
	assert.equal(badHash, 422);

	const [badExtraction] = await save(joe, commentsPath, {
		...key(),
		content_hash: docHash,
		extraction_id: unavailableExtractionId,
		page: 1,
		start: 0,
		end: 9,
		quote: "Section 1",
		comment: "Unavailable extraction",
	});
	assert.equal(badExtraction, 404);

	const [crossDealExtraction] = await save(joe, commentsPath, {
		...key(),
		content_hash: docHash,
		extraction_id: otherDealExtractionId,
		page: 1,
		start: 0,
		end: 10,
		quote: "Other deal",
		comment: "Cross-deal extraction",
	});
	assert.equal(crossDealExtraction, 404);

	const [badQuote] = await save(joe, commentsPath, {
		...key(),
		content_hash: docHash,
		extraction_id: firstExtractionId,
		page: 1,
		start: 0,
		end: 9,
		quote: "Section 2",
		comment: "Mismatched quote",
	});
	assert.equal(badQuote, 422);

	// Private email attachment and lead document cannot be read or commented on under a deal.
	for (const forbiddenDoc of [privateAttachmentId, leadDocId, otherDealDocId]) {
		const [readStatus] = await save(
			joe,
			`deals/${dealId}/documents/${forbiddenDoc}/comments`,
			{},
			"GET",
		);
		assert.equal(readStatus, 404);
		const [writeStatus] = await save(
			joe,
			`deals/${dealId}/documents/${forbiddenDoc}/comments`,
			{
				...key(),
				content_hash: docHash,
				extraction_id: firstExtractionId,
				page: 1,
				start: 0,
				end: 9,
				quote: "Section 1",
				comment: "Private source",
			},
		);
		assert.equal(writeStatus, 404);
	}

	// Revoked / unprovisioned partner is rejected on read and write.
	const [revokedRead] = await save(
		{ user: "revoked" },
		commentsPath,
		{},
		"GET",
	);
	assert.equal(revokedRead, 422);
	const [revokedWrite] = await save({ user: "revoked" }, commentsPath, {
		...key(),
		content_hash: docHash,
		extraction_id: firstExtractionId,
		page: 1,
		start: 0,
		end: 9,
		quote: "Section 1",
		comment: "Revoked caller",
	});
	assert.equal(revokedWrite, 422);
});

test("withholds quote when extraction becomes unavailable and refuses email draft preparation from unavailable comment", async () => {
	const tempExtraction = randomUUID();
	const quote = "Temporary clause for revocation check.";
	await db.query("begin; set local engine.job = 'old_system';");
	await db.query(
		`insert into document_extraction
			(id, document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages)
		values
			($1, $2, $3, '2026-01-03T10:00:00Z', 'text_layer', 'v3', 'page-text.v1', 'produced', array[$4::text])`,
		[tempExtraction, docId, dealId, quote],
	);
	await db.query("commit");
	const [commentStatus, comment] = await save(joe, commentsPath, {
		...key(),
		content_hash: docHash,
		extraction_id: tempExtraction,
		page: 1,
		start: 0,
		end: quote.length,
		quote,
		comment: "Review before revocation",
	});
	assert.equal(commentStatus, 201);
	const [noteStatus, note] = await save(joe, notesPath, {
		...key(),
		comment_id: comment.id,
		revision: 1,
	});
	assert.equal(noteStatus, 201);

	// Mark the extraction unavailable; quotes must be withheld on reads and email draft prep must fail.
	await db.query("begin; set local engine.job = 'old_system';");
	await db.query(
		`update document_extraction set status = 'unavailable', pages = '{}' where id = $1`,
		[tempExtraction],
	);
	await db.query("commit");

	const [listStatus, listed] = await save(joe, commentsPath, {}, "GET");
	assert.equal(listStatus, 200);
	const withheldComment = (listed.comments as Record<string, unknown>[]).find(
		(item) => item.id === comment.id,
	);
	assert.ok(withheldComment);
	assert.equal(withheldComment.available, false);
	assert.equal(withheldComment.unavailable, true);
	assert.equal("quote" in withheldComment, false);

	const [citeStatus, withheldCite] = await save(
		joe,
		`deals/${dealId}/activities/${note.activity_id}/citation`,
		{},
		"GET",
	);
	assert.equal(citeStatus, 200);
	assert.equal(withheldCite.available, false);
	assert.equal(withheldCite.unavailable, true);
	assert.equal("quote" in withheldCite, false);

	const [draftRefused] = await save(joe, emailDraftPath, {
		...key(),
		comments: [{ id: comment.id, revision: 1 }],
		recipients: ["counsel@example.com"],
	});
	assert.equal(draftRefused, 409);
});

test("reusing an idempotency key on a second comment edit or delete returns 409 key_reuse and partner receipts stay isolated", async () => {
	const quote1 = "Base rent is $42/SF.";
	const start1 = page1Original.indexOf(quote1);
	const quote2 = "Option notice is 180 days.";
	const start2 = page1Original.indexOf(quote2);

	const sharedCreateKey = randomUUID();
	const [c1Status, c1] = await save(joe, commentsPath, {
		idempotency_key: sharedCreateKey,
		content_hash: docHash,
		extraction_id: firstExtractionId,
		page: 1,
		start: start1,
		end: start1 + quote1.length,
		quote: quote1,
		comment: "First comment",
	});
	assert.equal(c1Status, 201);

	// partnerReceipt scopes receipts to the acting partner so Dell gets 409 key_reuse without reading Joe's receipt.
	const [dellCreateStatus, dellCreateBody] = await save(dell, commentsPath, {
		idempotency_key: sharedCreateKey,
		content_hash: docHash,
		extraction_id: firstExtractionId,
		page: 1,
		start: start1,
		end: start1 + quote1.length,
		quote: quote1,
		comment: "First comment",
	});
	assert.equal(dellCreateStatus, 409);
	assert.equal(dellCreateBody.error, "key_reuse");
	const { rows: commentReceipt } = await db.query<{
		knowledge_user_id: string | null;
	}>("select knowledge_user_id from save_receipt where idempotency_key = $1", [
		sharedCreateKey,
	]);
	assert.equal(commentReceipt[0]?.knowledge_user_id, joeId);

	// Notes route also records partnerReceipt scoped to the acting partner.
	const sharedNoteKey = randomUUID();
	const [joeNoteStatus] = await save(joe, notesPath, {
		idempotency_key: sharedNoteKey,
		comment_id: c1.id,
		revision: 1,
		text: "Shared key note",
	});
	assert.equal(joeNoteStatus, 201);
	const { rows: noteReceipt } = await db.query<{
		knowledge_user_id: string | null;
	}>("select knowledge_user_id from save_receipt where idempotency_key = $1", [
		sharedNoteKey,
	]);
	assert.equal(noteReceipt[0]?.knowledge_user_id, joeId);

	const [c2Status, c2] = await save(joe, commentsPath, {
		...key(),
		content_hash: docHash,
		extraction_id: firstExtractionId,
		page: 1,
		start: start2,
		end: start2 + quote2.length,
		quote: quote2,
		comment: "Second comment",
	});
	assert.equal(c2Status, 201);

	// Reusing the same idempotency_key + body on a second comment's /edit must return 409 key_reuse and leave c2 untouched.
	const editKey = randomUUID();
	const [edit1Status, edit1Body] = await save(
		joe,
		`${commentsPath}/${c1.id}/edit`,
		{
			idempotency_key: editKey,
			revision: 1,
			comment: "Same edited text",
		},
	);
	assert.equal(edit1Status, 200);
	assert.equal(edit1Body.id, c1.id);

	const [edit2Status, edit2Body] = await save(
		joe,
		`${commentsPath}/${c2.id}/edit`,
		{
			idempotency_key: editKey,
			revision: 1,
			comment: "Same edited text",
		},
	);
	assert.equal(edit2Status, 409);
	assert.equal(edit2Body.error, "key_reuse");

	const [, listedAfterEdit] = await save(joe, commentsPath, {}, "GET");
	const c2AfterEdit = (
		listedAfterEdit.comments as Record<string, unknown>[]
	).find((item) => item.id === c2.id);
	assert.equal(c2AfterEdit?.comment, "Second comment");
	assert.equal(c2AfterEdit?.revision, 1);

	// Reusing the same idempotency_key + body on a second comment's /delete must return 409 key_reuse and leave c2 intact.
	const [c1EditAgain] = await save(joe, `${commentsPath}/${c1.id}/edit`, {
		...key(),
		revision: 2,
		comment: "Prepare for delete",
	});
	assert.equal(c1EditAgain, 200);
	const [c2Bump] = await save(joe, `${commentsPath}/${c2.id}/edit`, {
		...key(),
		revision: 1,
		comment: "Bump c2 to rev 2",
	});
	assert.equal(c2Bump, 200);
	const [c2Bump3] = await save(joe, `${commentsPath}/${c2.id}/edit`, {
		...key(),
		revision: 2,
		comment: "Bump c2 to rev 3",
	});
	assert.equal(c2Bump3, 200);

	const deleteKey = randomUUID();
	const [del1Status] = await save(joe, `${commentsPath}/${c1.id}/delete`, {
		idempotency_key: deleteKey,
		revision: 3,
	});
	assert.equal(del1Status, 200);

	const [del2Status, del2Body] = await save(
		joe,
		`${commentsPath}/${c2.id}/delete`,
		{
			idempotency_key: deleteKey,
			revision: 3,
		},
	);
	assert.equal(del2Status, 409);
	assert.equal(del2Body.error, "key_reuse");

	const [, listedAfterDelete] = await save(joe, commentsPath, {}, "GET");
	const c2AfterDelete = (
		listedAfterDelete.comments as Record<string, unknown>[]
	).find((item) => item.id === c2.id);
	assert.ok(c2AfterDelete);
	assert.equal(c2AfterDelete.comment, "Bump c2 to rev 3");
});

test("withholds derived draft subject and body and refuses approval when a bound clause extraction becomes unavailable", async () => {
	const draftExtraction = randomUUID();
	const quote = "Confidential clause text that must not leak after revocation.";
	await db.query("begin; set local engine.job = 'old_system';");
	await db.query(
		`insert into document_extraction
			(id, document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages)
		values
			($1, $2, $3, '2026-01-04T10:00:00Z', 'text_layer', 'v4', 'page-text.v1', 'produced', array[$4::text])`,
		[draftExtraction, docId, dealId, quote],
	);
	await db.query("commit");

	const [commentStatus, comment] = await save(joe, commentsPath, {
		...key(),
		content_hash: docHash,
		extraction_id: draftExtraction,
		page: 1,
		start: 0,
		end: quote.length,
		quote,
		comment: "Check indemnity cap",
	});
	assert.equal(commentStatus, 201);

	const [draftStatus, draft] = await save(joe, emailDraftPath, {
		...key(),
		comments: [{ id: comment.id, revision: 1 }],
		recipients: ["counsel@example.com"],
	});
	assert.equal(draftStatus, 201);
	assert.ok(String(draft.body).includes(quote));

	// Revoke extraction after the draft is prepared.
	await db.query("begin; set local engine.job = 'old_system';");
	await db.query(
		`update document_extraction set status = 'unavailable', pages = '{}' where id = $1`,
		[draftExtraction],
	);
	await db.query("commit");

	// Reading the draft must withhold derived subject and body as well as comment quote.
	const readRes = await docRequest("joe", `/email-drafts/${draft.draft_id}`);
	assert.equal(readRes.status, 200);
	const withheldCard = (await readRes.json()) as Record<string, unknown>;
	assert.equal(withheldCard.unavailable, true);
	assert.equal("subject" in withheldCard, false);
	assert.equal("body" in withheldCard, false);
	const withheldComments = withheldCard.comments as Record<string, unknown>[];
	assert.equal(withheldComments[0]?.unavailable, true);
	assert.equal("quote" in (withheldComments[0] ?? {}), false);

	// Approving the draft must be refused with 409 draft_changed and create zero releases.
	const approveRes = await docRequest(
		"joe",
		`/email-drafts/${draft.draft_id}/approval`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				version: 1,
				recipients: ["counsel@example.com"],
				subject: String(draft.subject),
				body: String(draft.body),
			}),
		},
	);
	assert.equal(approveRes.status, 409);
	const approveBody = (await approveRes.json()) as Record<string, unknown>;
	assert.equal(approveBody.error, "draft_changed");
	assert.equal(approveBody.reason, "destination_unavailable");

	const { rows: releases } = await db.query(
		"select 1 from reply_draft_release where doc_email_draft_id = $1",
		[draft.draft_id],
	);
	assert.equal(releases.length, 0);

	// Reading the draft's conversation must withhold revoked quotes from context, email_draft, and answer.proposal.
	const conversationRes = await docRequest(
		"joe",
		`/conversations/${draft.conversation_id}`,
	);
	assert.equal(conversationRes.status, 200);
	const conversationBody = (await conversationRes.json()) as {
		turns: Array<{
			context: { comments: Record<string, unknown>[] };
			answer: { proposal: Record<string, unknown> };
			email_draft: Record<string, unknown>;
		}>;
	};
	assert.equal(JSON.stringify(conversationBody).includes(quote), false);
	const turn = conversationBody.turns[0];
	assert.ok(turn);
	assert.equal(turn.context.comments[0]?.available, false);
	assert.equal(turn.context.comments[0]?.unavailable, true);
	assert.equal("quote" in (turn.context.comments[0] ?? {}), false);
	assert.equal(turn.email_draft.unavailable, true);
	assert.equal("subject" in turn.email_draft, false);
	assert.equal("body" in turn.email_draft, false);
	const turnDraftComments = turn.email_draft.comments as Record<
		string,
		unknown
	>[];
	assert.equal(turnDraftComments[0]?.unavailable, true);
	assert.equal("quote" in (turnDraftComments[0] ?? {}), false);
	assert.equal(turn.answer.proposal.unavailable, true);
	assert.equal("subject" in turn.answer.proposal, false);
	assert.equal("body" in turn.answer.proposal, false);

	// Editing the draft after extraction revocation must refuse with 409 draft_changed and never leak the quote.
	const editRes = await docRequest(
		"joe",
		`/email-drafts/${draft.draft_id}/edit`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				version: 1,
				subject: "Edited subject after revocation",
			}),
		},
	);
	assert.equal(editRes.status, 409);
	const editBody = (await editRes.json()) as Record<string, unknown>;
	assert.equal(editBody.error, "draft_changed");
	assert.equal(editBody.reason, "destination_unavailable");
	assert.equal(JSON.stringify(editBody).includes(quote), false);
	const { rows: draftVersion } = await db.query<{ version: number }>(
		"select version from doc_email_draft where id = $1",
		[draft.draft_id],
	);
	assert.equal(draftVersion[0]?.version, 1);
});

test("refuses mail_capture dispatch with 409 draft_changed when a bound clause extraction becomes unavailable after approval", async () => {
	const dispatchExtraction = randomUUID();
	const quote = "Approved clause text later revoked before mail dispatch.";
	await db.query("begin; set local engine.job = 'old_system';");
	await db.query(
		`insert into document_extraction
			(id, document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages)
		values
			($1, $2, $3, '2026-01-05T10:00:00Z', 'text_layer', 'v5', 'page-text.v1', 'produced', array[$4::text])`,
		[dispatchExtraction, docId, dealId, quote],
	);
	await db.query("commit");

	const [commentStatus, comment] = await save(joe, commentsPath, {
		...key(),
		content_hash: docHash,
		extraction_id: dispatchExtraction,
		page: 1,
		start: 0,
		end: quote.length,
		quote,
		comment: "Confirm notice period before dispatch",
	});
	assert.equal(commentStatus, 201);

	const [draftStatus, draft] = await save(joe, emailDraftPath, {
		...key(),
		comments: [{ id: comment.id, revision: 1 }],
		recipients: ["counsel@example.com"],
	});
	assert.equal(draftStatus, 201);

	const approveRes = await docRequest(
		"joe",
		`/email-drafts/${draft.draft_id}/approval`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				version: 1,
				recipients: ["counsel@example.com"],
				subject: String(draft.subject),
				body: String(draft.body),
			}),
		},
	);
	assert.equal(approveRes.status, 200);
	const approved = (await approveRes.json()) as {
		copies: Array<{ draft_id: string; version: number }>;
	};
	const copy = approved.copies[0];
	assert.ok(copy);

	const mailJob = { job: "mail_capture", for_user: "joe" };
	const [claimStatus, claim] = await save(
		mailJob,
		`reply-drafts/${copy.draft_id}/claim`,
		{ ...key(), version: copy.version },
	);
	assert.equal(claimStatus, 200);

	// Revoke extraction between approval/claim and dispatch.
	await db.query("begin; set local engine.job = 'old_system';");
	await db.query(
		`update document_extraction set status = 'unavailable', pages = '{}' where id = $1`,
		[dispatchExtraction],
	);
	await db.query("commit");

	const [dispatchStatus, dispatchBody] = await save(
		mailJob,
		`reply-drafts/${copy.draft_id}/dispatch`,
		{
			...key(),
			version: copy.version,
			attempt_id: randomUUID(),
			claim_token: claim.claim_token,
			manifest_sha256: claim.manifest_sha256,
		},
	);
	assert.equal(dispatchStatus, 409);
	assert.equal(dispatchBody.error, "draft_changed");
	assert.equal(dispatchBody.reason, "destination_unavailable");

	const { rows: releaseState } = await db.query<{
		outcome: string | null;
		doc_refusal_reason: string | null;
		dispatched_at: string | null;
	}>(
		"select outcome, doc_refusal_reason, dispatched_at from reply_draft_release where draft_id = $1 and approved_revision = $2",
		[copy.draft_id, copy.version],
	);
	assert.equal(releaseState[0]?.outcome, "failed");
	assert.equal(releaseState[0]?.doc_refusal_reason, "destination_unavailable");
	assert.equal(releaseState[0]?.dispatched_at, null);
});

test("migration add-deal-document-comments.sql is strictly idempotent", async () => {
	const isolated = copyTest();
	await isolated.setup();
	try {
		const migration = await readSchema("add-deal-document-comments.sql");
		await isolated.db.query(migration);
		await isolated.db.query(migration);
	} finally {
		await isolated.cleanup();
	}
});

async function contractFixture(pages: string[], kind = "other") {
	const deal = randomUUID();
	const property = randomUUID();
	const offer = randomUUID();
	const agreed = randomUUID();
	const prior = randomUUID();
	const draft = randomUUID();
	const extraction = randomUUID();
	const helper = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${helper}', 'person', 'Example Assistant');
		insert into app_user (id, slug) values ('${helper}', '${helper}'), ('${attorneyId}', 'counsel') on conflict do nothing;
		insert into property (id, address) values ('${property}', '123 Example Lane');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example ${deal}', '${joeId}');
		insert into deal_property (deal_id, property_id) values ('${deal}', '${property}');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${attorneyId}', 'attorney');
		insert into offer (id, deal_id, property_id, round, from_party_id, from_role, offered_at, status, other_terms) values
			('${offer}', '${deal}', '${property}', 2, '${attorneyId}', 'attorney', now(), 'accepted', 'Assignment: consent permitted'),
			(gen_random_uuid(), '${deal}', '${property}', 3, '${attorneyId}', 'attorney', now(), 'open', 'Guaranty: unlimited');
		insert into document_kind (slug, label) values ('amendment','Amendment') on conflict do nothing;
		insert into document (id, deal_id, name, r2_key, content_type, sha256, bytes, kind, version, supersedes_id) values
			('${agreed}', '${deal}', 'Terms.pdf', '${agreed}', 'application/pdf', repeat('1',64), 24, 'loi', 1, null),
			('${prior}', '${deal}', 'Redline.pdf', '${prior}', 'application/pdf', repeat('2',64), 30, '${kind}', 1, null),
			('${draft}', '${deal}', 'Contract.pdf', '${draft}', 'application/pdf', repeat('3',64), 32, '${kind}', 2, '${prior}');
		insert into offer_document (offer_id, document_id) values ('${offer}', '${agreed}');
		insert into document_extraction (document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages) values
			('${agreed}', '${deal}', now(), 'pdf_text', 'v1', 'v1', 'produced',
			array['Use: dental' || chr(10) || 'Options: two renewals', 'Guaranty capped at $50,000.' || chr(10) || 'TI: $40/SF' || chr(10) || 'Exclusivity: dental']),
			('${prior}', '${deal}', now(), 'pdf_text', 'v1', 'v1', 'produced', array['Guaranty capped at $25,000.', 'Delivery: June']);`);
	await db.query(
		`insert into document_extraction (id, document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages)
		 values ($1,$2,$3,now(),'pdf_text','v1','v1',$4,$5)`,
		[
			extraction,
			draft,
			deal,
			pages.join("").trim() ? "produced" : "no_text",
			pages,
		],
	);
	await db.query("commit");
	const path = `deals/${deal}/documents/${draft}/contract-comparison`;
	const read = async (user = joe) => {
		const [status, result] = await save(user, path, {}, "GET");
		assert.equal(status, 200, JSON.stringify(result));
		return result as ContractComparison;
	};
	return { deal, offer, agreed, prior, draft, extraction, helper, path, read };
}

test("contract comparison cites the accepted round, prior redline and draft for a missing guaranty cap", async () => {
	const f = await contractFixture([
		"Use: medical\nAssignment: prohibited",
		"Guaranty is unlimited.\nTenant improvements: $20/SF",
	]);
	const result = await f.read();
	assert.equal(result.offer_id, f.offer);
	assert.equal(result.round, 2);
	const { findings } = result;
	assert.deepEqual(findings.map((row) => row.clause).sort(), [
		"Assignment",
		"Delivery",
		"Exclusivity",
		"Guaranty",
		"Options",
		"Tenant improvements",
		"Use",
	]);
	const cap = findings.find((row) => row.clause === "Guaranty");
	assert.match(cap?.impact ?? "", /cap/i);
	assert.partialDeepStrictEqual(cap?.evidence, [
		{ document_id: f.agreed, page: 2, quote: "Guaranty capped at $50,000." },
		{ document_id: f.prior, page: 1, quote: "Guaranty capped at $25,000." },
		{
			document_id: f.draft,
			extraction_id: f.extraction,
			page: 2,
			quote: "Guaranty is unlimited.",
		},
	]);
	assert.equal(
		findings.find((row) => row.clause === "Exclusivity")?.status,
		"omitted",
	);
	assert.match(result.transmittal, /Terms.pdf.*p\. 2.*50,000/);
	assert.match(result.transmittal, /Contract.pdf.*p\. 2.*unlimited/);
	assert.match(result.questions.join("\n"), /Guaranty/);
	assert.equal(
		(
			await save(
				joe,
				`${f.path}?extraction_id=${otherDealExtractionId}`,
				{},
				"GET",
			)
		)[0],
		404,
	);
});

test("contract comparison marks blank and scanned pages unreadable and never infers omission from them", async () => {
	for (const pages of [
		["Use: dental", "  ", "[Scanned page]"],
		["Use: dental", "[Scanned page 2]", "Page 3 of 3"],
		["", " "],
	]) {
		const result = await (await contractFixture(pages)).read();
		assert.deepEqual(
			result.unreadable.map((item) => item.page),
			pages.length === 3 ? [2, 3] : [1, 2],
		);
		assert.match(result.transmittal, /unreadable/i);
		assert.equal(
			result.findings.some((row) => row.status === "omitted"),
			false,
		);
	}
});

test("contract comparison keeps silent amendment terms open and compares explicit changes", async () => {
	const result = await (
		await contractFixture(["Assignment: prohibited"], "amendment")
	).read();
	assert.deepEqual(
		result.findings.map((row) => row.clause),
		["Assignment"],
	);
});

test("only a partner or this deal's counsel can resolve a contract question for these exact sources", async () => {
	const f = await contractFixture(["Guaranty is unlimited.\nUse: medical"]);
	const path = `${f.path}/resolve`;
	const input = {
		idempotency_key: randomUUID(),
		extraction_id: f.extraction,
		resolution: "Restore the agreed cap.",
	};
	assert.equal((await save({ user: f.helper }, path, input))[0], 403);
	assert.equal(
		(await save({ job: "mail_capture", for_user: "joe" }, path, input))[0],
		404,
	);
	assert.equal((await f.read({ user: f.helper })).can_resolve, false);
	const { findings: rows } = await f.read();
	for (const [actor, clause] of [
		[joe, "Guaranty"],
		[{ user: "counsel" }, "Use"],
	] as const) {
		const body = {
			...input,
			idempotency_key: rows.find((row) => row.clause === clause)?.id,
		};
		assert.equal((await save({ user: f.helper }, path, body))[0], 403);
		assert.equal((await save(actor, path, body))[0], 201);
		assert.equal((await save(actor, path, body))[1].replayed, true);
	}
	const after = await f.read(dell);
	assert.doesNotMatch(after.questions.join("\n"), /Guaranty|Use/);
	assert.match(JSON.stringify(after.findings), /Restore the agreed cap/);
	await db.query(
		`begin; set local engine.job='old_system'; update document_extraction set pages=array['Use: revised'] where document_id='${f.agreed}'; commit`,
	);
	assert.equal(
		(
			await save(joe, path, {
				...input,
				idempotency_key: rows.find((row) => row.clause === "Options")?.id,
			})
		)[0],
		409,
	);
});

test("contract comparison keeps wrapped guaranty limits, ignores identical clauses and cites the pages searched for omissions", async () => {
	const f = await contractFixture([
		"Guaranty\nNo cap on liability.",
		"Purchase price: $500,000.",
	]);
	await db.query(`begin; set local engine.job='old_system';
		update document_extraction set pages=array['Guaranty' || chr(10) || 'Liability capped at $50,000.', 'Purchase price: $500,000.']
			where document_id='${f.agreed}';
		update document_extraction set pages=array['Delivery: June'] where document_id='${f.prior}'; commit`);
	const result = await f.read();
	assert.match(result.transmittal, /50,000/);
	assert.match(result.transmittal, /Contract.pdf v2.*pp. 1-2/);
	assert.doesNotMatch(result.questions.join("\n"), /Purchase price/);
	assert.match(result.questions.join("\n"), /cap not found/i);
});

test("contract comparison pins the offer of a signed lease and its previous version after another acceptance", async () => {
	const f = await contractFixture(["Guaranty is unlimited."]);
	const lease = randomUUID();
	const client = randomUUID();
	await db.query(`begin; set local engine.job='old_system';
		insert into party (id,kind,name,how_found) values ('${client}','company','Example Occupant','referral');
		insert into party_role (party_id,role) values ('${client}','client');
		insert into deal_party (deal_id,party_id,role) values ('${f.deal}','${client}','client');
		insert into lease (id,deal_id,party_id,property_id)
			select '${lease}',deal_id,'${client}',property_id from offer where id='${f.offer}';
		insert into lease_version (lease_id,version,offer_id,document_id,expiration_on) values
			('${lease}',1,'${f.offer}','${f.prior}','2030-01-01'),
			('${lease}',2,'${f.offer}','${f.draft}','2031-01-01');
		update offer set status='superseded' where id='${f.offer}';
		update offer set status='accepted' where deal_id='${f.deal}' and round=3;
		commit`);
	const result = await f.read();
	assert.equal(result.offer_id, f.offer);
	assert.match(result.transmittal, /50,000/);
	const amendment = randomUUID();
	await db.query(`begin; set local engine.job='old_system';
		insert into document (id,deal_id,name,r2_key,content_type,sha256,bytes,kind)
			values ('${amendment}','${f.deal}','Amendment.pdf','${amendment}','application/pdf',repeat('4',64),25,'amendment');
		insert into document_extraction (document_id,deal_id,extracted_at,method,extractor_version,text_format_version,status,pages)
			values ('${amendment}','${f.deal}',now(),'pdf_text','v1','v1','produced',array['Guaranty capped at $90,000.']); commit`);
	const [status, incoming] = await save(
		joe,
		f.path.replace(f.draft, amendment),
		{},
		"GET",
	);
	assert.equal(status, 200);
	assert.equal(incoming.round, 3);
	assert.match(
		String(incoming.transmittal),
		/Prior Contract.pdf v2.*unlimited/,
	);
});
