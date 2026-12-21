import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
	laneCFixture,
	samplePdf,
} from "../../client-portal/uploads.test-support.ts";
import type { DocumentConverter } from "../document-reading.ts";

const post = (data: unknown) => ({
	method: "POST",
	headers: { "Content-Type": "application/json" },
	body: JSON.stringify(data),
});

const portal = "https://client.example.test";
const notice = ({
	from,
	to,
	cc,
	replyTo,
	subject,
	text,
}: EmailMessageBuilder) => ({
	from,
	to,
	cc,
	replyTo,
	subject,
	text,
});

type Listing = {
	requests: {
		id: string;
		requested_by: string;
		accepted_types: string[];
		state: string;
		review_note: string;
		uploads: { state: string }[];
	}[];
};

test("DC-1 a partner can request a file only from an enrolled contact on that deal", async (t) => {
	const f = await laneCFixture(t);
	const document = {
		party_id: f.other,
		label: "Example new request",
		due_on: "2030-01-02",
		accepted_types: ["application/pdf"],
	};
	assert.equal(
		(await f.partner("requests/create", post(document), f.siblingDeal)).status,
		404,
	);
	const result = await f.partner("requests/create", post(document));
	assert.equal(result.status, 201);
	const { id } = await result.json<{ id: string }>();
	const client = await (
		await f.client(`/deals/${f.deal}/documents`, {}, "other")
	).json<Listing>();
	assert.equal(client.requests[0]?.id, id);
	assert.equal(client.requests[0]?.requested_by, "Example broker");
	assert.deepEqual(client.requests[0]?.accepted_types, document.accepted_types);
	await f.pending();
	assert.deepEqual(f.mail.map(notice), [
		{
			from: { name: "Example broker", email: "portal@doctorcre.com" },
			to: "other@example.test",
			cc: undefined,
			replyTo: undefined,
			subject: "Example broker requested a document",
			text: `Example broker asked you for a document in your client portal.\n\n${portal}/deals/${f.deal}/documents\n\nSign in with this email address to see it.`,
		},
	]);
});

test("a mail outage or a missing mail binding never fails the request that earned the notice", async (t) => {
	const f = await laneCFixture(t);
	const create = () =>
		f.partner(
			"requests/create",
			post({ party_id: f.member, label: "Example outage request" }),
		);
	f.env.PORTAL_MAIL.send = async () => {
		throw new Error("Example mail outage");
	};
	assert.equal((await create()).status, 201);
	await f.pending();
	Reflect.deleteProperty(f.env, "PORTAL_MAIL");
	assert.equal((await create()).status, 201);
	await f.pending();
	assert.deepEqual(f.mail, []);
});

test("DC-6 re-upload keeps the earlier file, then concurrent accepts file the next upload once", async (t) => {
	const f = await laneCFixture(t);
	const upload = async (pdf = samplePdf()) => {
		const result = await f.client(
			`/deals/${f.deal}/requests/${f.request}/upload?attempt=${randomUUID()}&extension=pdf`,
			{
				method: "POST",
				headers: { "Content-Type": "application/pdf" },
				body: Uint8Array.from(pdf),
			},
		);
		assert.equal(result.status, 201);
		return (await result.json<{ upload_id: string }>()).upload_id;
	};
	const old = await upload();
	await f.pending();
	const returned = await f.partner(
		`requests/${old}/review`,
		post({ decision: "needs_reupload", note: "Please include all pages" }),
	);
	assert.equal(returned.status, 200);
	await f.pending();
	const returnedNotice = {
		from: { name: "Example broker", email: "portal@doctorcre.com" },
		to: "member@example.test",
		cc: undefined,
		replyTo: undefined,
		subject: "Example broker needs another copy of a document",
		text: `Example broker reviewed a document you uploaded and asked for a new copy.\n\n${portal}/deals/${f.deal}/documents\n\nSign in with this email address to see it.`,
	};
	assert.deepEqual(f.mail.map(notice), [returnedNotice]);
	const client = await (
		await f.client(`/deals/${f.deal}/documents`)
	).json<Listing>();
	assert.equal(client.requests[0]?.state, "requested");
	assert.equal(client.requests[0]?.review_note, "Please include all pages");
	const current = await upload(samplePdf("/Example true"));
	await f.pending();
	const accept = () =>
		f.partner(`requests/${current}/review`, post({ decision: "accepted" }));
	const answers = await Promise.all([accept(), accept()]);
	assert.deepEqual(
		answers.map((answer) => answer.status),
		[200, 200],
	);
	const [first, second] = await Promise.all(
		answers.map((answer) =>
			answer.json<{ state: string; document_id: string }>(),
		),
	);
	assert.deepEqual(first, second);
	assert.equal(first?.state, "accepted");
	const { rows } = await f.db.query(
		"select id from document where r2_key like 'portal-quarantine/%'",
	);
	assert.deepEqual(rows, [{ id: first?.document_id }]);
	const list = await (await f.partner("requests/list")).json<Listing>();
	assert.deepEqual(
		list.requests[0]?.uploads.map(
			(version: { state: string }) => version.state,
		),
		["accepted", "needs_reupload"],
	);
	assert.equal((await f.partner(`requests/${old}/file`)).status, 200);
	assert.equal(
		(await f.partner(`requests/${old}/file`, {}, f.siblingDeal)).status,
		404,
	);
	await f.pending();
	assert.deepEqual(
		f.mail.map(notice),
		[returnedNotice],
		"accepting and repeating a review mail nothing more",
	);
});

type Obligation = {
	id: string;
	state: string;
	chase: string;
	review_note: string | null;
	uploads: {
		id: string;
		state: string;
		review_note: string | null;
		filed_as: string | null;
	}[];
};

test("S03 a returned file pauses the chase, keeps the request open, and a replacement is confirmed then filed separately", async (t) => {
	const f = await laneCFixture(t);
	const listed = async () => {
		const list = await (await f.partner("requests/list")).json<{
			requests: Obligation[];
		}>();
		const found = list.requests.find(({ id }) => id === f.request);
		assert.ok(found);
		return found;
	};
	const upload = (bytes: Buffer) =>
		f.client(
			`/deals/${f.deal}/requests/${f.request}/upload?attempt=${randomUUID()}&extension=pdf`,
			{
				method: "POST",
				headers: { "Content-Type": "application/pdf" },
				body: Uint8Array.from(bytes),
			},
		);
	const filed = async () =>
		(
			await f.db.query(
				"select kind from document where r2_key like 'portal-quarantine/%'",
			)
		).rows;
	assert.equal((await listed()).chase, "active");

	const wrong = await upload(samplePdf());
	assert.equal(wrong.status, 201);
	const { upload_id: wrongId } = await wrong.json<{ upload_id: string }>();
	await f.pending();
	const received = await listed();
	assert.equal(received.state, "in_review", "the request stays open");
	assert.equal(received.chase, "paused");
	assert.equal(
		(await f.partner(`requests/${wrongId}/filing`, post({ kind: "lease" })))
			.status,
		404,
		"a file in review is never filed",
	);
	assert.equal(
		(
			await f.partner(
				`requests/${wrongId}/review`,
				post({ decision: "needs_reupload", note: "Page 2 is missing" }),
			)
		).status,
		200,
	);
	const reopened = await listed();
	assert.equal(reopened.state, "requested");
	assert.equal(reopened.chase, "active");
	assert.deepEqual(await filed(), []);

	const again = await upload(samplePdf());
	assert.equal(again.status, 409);
	assert.deepEqual(await again.json(), {
		error: "file_already_returned",
		message:
			"This file was already returned for changes. Upload an updated file.",
	});
	assert.equal((await f.db.query("select from portal_upload")).rowCount, 1);
	assert.equal((await listed()).chase, "active");

	const replacement = await upload(samplePdf("/Example true"));
	assert.equal(replacement.status, 201);
	const { upload_id } = await replacement.json<{ upload_id: string }>();
	await f.pending();
	assert.equal((await listed()).chase, "paused");
	assert.equal(
		(
			await f.partner(
				`requests/${upload_id}/review`,
				post({ decision: "accepted" }),
			)
		).status,
		200,
	);
	const confirmed = await listed();
	assert.equal(confirmed.state, "accepted");
	assert.equal(confirmed.chase, "done");
	assert.equal(confirmed.uploads[0]?.filed_as, null, "confirmed is not filed");
	assert.deepEqual(await filed(), [{ kind: "other" }]);

	const file = (kind: string, scope = f.deal, id = upload_id) =>
		f.partner(`requests/${id}/filing`, post({ kind }), scope);
	assert.equal((await file("other")).status, 400);
	assert.equal((await file("lease", f.siblingDeal)).status, 404);
	assert.equal((await file("lease", f.deal, wrongId)).status, 404);
	const answers = await Promise.all([file("lease"), file("lease")]);
	assert.deepEqual(await Promise.all(answers.map((answer) => answer.json())), [
		{ filed_as: "lease" },
		{ filed_as: "lease" },
	]);
	const refiled = await file("loi");
	assert.equal(refiled.status, 409);
	assert.deepEqual(await refiled.json(), {
		error: "already_filed",
		filed_as: "lease",
	});
	assert.deepEqual(await filed(), [{ kind: "lease" }]);
	assert.deepEqual(
		(await listed()).uploads.map(({ id, state, review_note, filed_as }) => ({
			id,
			state,
			review_note,
			filed_as,
		})),
		[
			{
				id: upload_id,
				state: "accepted",
				review_note: null,
				filed_as: "lease",
			},
			{
				id: wrongId,
				state: "needs_reupload",
				review_note: "Page 2 is missing",
				filed_as: null,
			},
		],
	);
});

test("S03 a request names one enrolled contact and never shows to another contact", async (t) => {
	const f = await laneCFixture(t);
	await f.db.query(
		"update portal_document_request set review_note = 'Example private note' where id = $1",
		[f.request],
	);
	const theirs = await (
		await f.client(`/deals/${f.deal}/documents`, {}, "other")
	).json<Listing>();
	assert.deepEqual(theirs.requests, []);
	await f.db.query(
		"update portal_enrollment set revoked_at = now() where deal_id = $1 and party_id = $2",
		[f.deal, f.other],
	);
	assert.equal(
		(
			await f.partner(
				"requests/create",
				post({ party_id: f.other, label: "Example signed page" }),
			)
		).status,
		404,
	);
	const list = await (await f.partner("requests/list")).json<{
		contacts: { party_id: string }[];
	}>();
	assert.deepEqual(
		list.contacts.map(({ party_id }) => party_id),
		[f.member],
	);
});

test("an accepted upload is read after the review commits, and a failed read still accepts it", async (t) => {
	const f = await laneCFixture(t);
	const sent: string[] = [];
	let failure: Error | undefined;
	const AI: DocumentConverter = {
		async toMarkdown({ name, blob }) {
			sent.push(`${name} ${blob.type}`);
			if (failure) throw failure;
			return { format: "markdown", data: "# Example statement" };
		},
	};
	Object.assign(f.env, { AI });
	const accept = async (request: string) => {
		const uploaded = await f.client(
			`/deals/${f.deal}/requests/${request}/upload?attempt=${randomUUID()}&extension=pdf`,
			{
				method: "POST",
				headers: { "Content-Type": "application/pdf" },
				body: Uint8Array.from(samplePdf()),
			},
		);
		assert.equal(uploaded.status, 201);
		const { upload_id } = await uploaded.json<{ upload_id: string }>();
		await f.pending();
		const review = await f.partner(
			`requests/${upload_id}/review`,
			post({ decision: "accepted" }),
		);
		assert.equal(review.status, 200);
		const { document_id } = await review.json<{ document_id: string }>();
		await f.pending();
		const { rows } = await f.db.query(
			"select status from document_extraction where document_id = $1",
			[document_id],
		);
		return rows;
	};
	failure = new Error("Example outage");
	assert.deepEqual(await accept(f.request), []);
	const created = await f.partner(
		"requests/create",
		post({ party_id: f.member, label: "Example statement" }),
	);
	assert.equal(created.status, 201);
	failure = undefined;
	assert.deepEqual(await accept((await created.json<{ id: string }>()).id), [
		{ status: "produced" },
	]);
	assert.equal(sent.length, 2);
	assert.ok(sent.every((call) => call.endsWith(".pdf application/pdf")));
});
