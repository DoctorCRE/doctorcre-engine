import assert from "node:assert/strict";
import test from "node:test";
import { laneCFixture } from "./uploads.test-support.ts";

type Listing = {
	requests: { id: string; label: string }[];
	documents: { release_id: string }[];
};

test("V-DB-10 lists and serves the exact Client Copy until its release is withdrawn", async (t) => {
	const f = await laneCFixture(t);
	const copy = "Example résumé\n";
	const {
		rows: [snapshot],
	} = await f.db.query<{ id: string }>(
		`
		insert into playbook_snapshot
			(deal_id, prepared_by_user_id, content, input_hash, released_by_user_id, released_at)
		values ($1, $2, $3, repeat('a', 64), $2, '2030-01-02T18:00:00Z')
		returning id
	`,
		[f.deal, f.owner, copy],
	);
	assert.ok(snapshot);
	const release = await f.partner("sharing/releases", {
		method: "POST",
		body: JSON.stringify({ kind: "client_copy", subject: snapshot.id }),
	});
	assert.equal(release.status, 201);
	const { id } = await release.json<{ id: string }>();
	const path = `/deals/${f.deal}/documents`;
	const listing = async () =>
		(await f.client(path)).json<{
			documents: { release_id: string; label: string; version_at: string }[];
		}>();
	const listed = (await listing()).documents;
	assert.equal(listed.length, 2);
	const item = listed.find(({ release_id }) => release_id === id);
	assert.equal(item?.label, "Client Copy");
	assert.equal(
		new Date(item.version_at).toISOString(),
		"2030-01-02T18:00:00.000Z",
	);
	const href = `/files/${id}`;
	const response = await f.client(href);
	assert.equal(response.status, 200);
	assert.equal(await response.text(), copy);
	assert.equal(
		response.headers.get("content-type"),
		"text/plain; charset=utf-8",
	);
	assert.equal(response.headers.get("x-content-type-options"), "nosniff");
	assert.equal(response.headers.get("cache-control"), "private, no-store");
	assert.match(
		response.headers.get("content-disposition") ?? "",
		/^attachment; .*filename\*=UTF-8''Client%20Copy\.txt$/,
	);
	const range = await f.client(href, { headers: { Range: "bytes=8-10" } });
	assert.equal(range.status, 206);
	assert.equal(await range.text(), "ré");
	assert.equal(
		(await f.partner(`sharing/releases/${id}/withdraw`, { method: "POST" }))
			.status,
		204,
	);
	assert.deepEqual(
		(await listing()).documents.map(({ release_id }) => release_id),
		[f.fileRelease],
	);
	assert.equal(
		(await f.client(href, { headers: { Range: "bytes=0-" } })).status,
		404,
	);
});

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
