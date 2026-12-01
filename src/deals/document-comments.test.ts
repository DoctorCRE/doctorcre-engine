import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Hono } from "hono";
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
const docApp = new Hono<{
	Bindings: NextSaveEnv["Bindings"];
	Variables: NextSaveEnv["Variables"] & { partner: { slug: string } };
}>()
	.use("/api/engine/doc/*", async (c, next) => {
		const slug = c.req.header("x-test-partner") ?? "joe";
		c.set("partner", { slug });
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
		insert into app_user (id, slug) values ('${joeId}', 'joe'), ('${dellId}', 'dell');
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

	const approveRes = await docRequest(
		"joe",
		`/email-drafts/${draft.draft_id}/approval`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				version: 1,
				recipients: card.recipients,
				subject: card.subject,
				body: card.body,
			}),
		},
	);
	assert.equal(approveRes.status, 200);
	const approvedCard = (await approveRes.json()) as {
		approved: boolean;
		copies: unknown[];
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
