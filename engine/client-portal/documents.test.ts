import assert from "node:assert/strict";
import test from "node:test";
import { laneCFixture } from "./uploads.test-support.ts";

type Listing = {
	requests: { id: string; label: string }[];
	documents: { release_id: string }[];
};

test("DC-2 and DC-7 show the addressed contact only their own request beside shared versions", async (t) => {
	const f = await laneCFixture(t);
	const path = `/deals/${f.deal}/documents`;
	const owner = await (await f.client(path)).json<Listing>();
	const coContact = await (await f.client(path, {}, "other")).json<Listing>();
	assert.deepEqual(
		owner.requests.map((request: { id: string; label: string }) => [
			request.id,
			request.label,
		]),
		[[f.request, "Requested example file"]],
	);
	assert.deepEqual(coContact.requests, []);
	assert.deepEqual(owner.documents, coContact.documents);
	assert.equal(owner.documents[0]?.release_id, f.fileRelease);
	assert.equal(
		(await f.client(`/deals/${f.siblingDeal}/documents`)).status,
		404,
	);
});

test("DC-8 serves attachments with UTF-8 filenames and checks each requested byte range", async (t) => {
	const f = await laneCFixture(t);
	const path = `/files/${f.fileRelease}`;
	const response = await f.client(path);
	assert.equal(response.status, 200);
	assert.equal(await response.text(), "abcdef");
	assert.equal(response.headers.get("x-content-type-options"), "nosniff");
	assert.equal(response.headers.get("cache-control"), "private, no-store");
	assert.equal(
		response.headers.get("content-disposition"),
		"attachment; filename=\"Ex_mple report.pdf\"; filename*=UTF-8''Ex%C3%A4mple%20report.pdf",
	);
	const range = await f.client(path, { headers: { Range: "bytes=1-3" } });
	assert.equal(range.status, 206);
	assert.equal(range.headers.get("content-range"), "bytes 1-3/6");
	assert.equal(await range.text(), "bcd");
	const unsatisfiable = await f.client(path, {
		headers: { Range: "bytes=9-" },
	});
	assert.equal(unsatisfiable.status, 416);
	assert.equal(unsatisfiable.headers.get("content-range"), "bytes */6");
	const head = await f.client(path, {
		method: "HEAD",
		headers: { Range: "bytes=-2" },
	});
	assert.equal(head.status, 206);
	assert.equal(head.headers.get("content-range"), "bytes 4-5/6");
	assert.equal(await head.text(), "");
	const reads = f.r2.calls.reads;
	await f.db.query(
		"update portal_release set withdrawn_at = now() where id = $1",
		[f.fileRelease],
	);
	assert.equal(
		(await f.client(path, { headers: { Range: "bytes=0-" } })).status,
		404,
	);
	assert.equal(f.r2.calls.reads, reads);
});
