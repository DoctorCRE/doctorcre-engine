import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
	laneCFixture,
	samplePdf,
} from "../../client-portal/uploads.test-support.ts";

const post = (data: unknown) => ({
	method: "POST",
	headers: { "Content-Type": "application/json" },
	body: JSON.stringify(data),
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
});

test("DC-6 re-upload keeps the earlier file, then concurrent accepts file the next upload once", async (t) => {
	const f = await laneCFixture(t);
	const upload = async () => {
		const result = await f.client(
			`/deals/${f.deal}/requests/${f.request}/upload?attempt=${randomUUID()}&extension=pdf`,
			{
				method: "POST",
				headers: { "Content-Type": "application/pdf" },
				body: Uint8Array.from(samplePdf()),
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
	const client = await (
		await f.client(`/deals/${f.deal}/documents`)
	).json<Listing>();
	assert.equal(client.requests[0]?.state, "requested");
	assert.equal(client.requests[0]?.review_note, "Please include all pages");
	const current = await upload();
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
});
