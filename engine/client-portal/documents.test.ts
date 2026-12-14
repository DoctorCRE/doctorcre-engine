import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { routePortal } from "./router.ts";
import { cookieNames, randomToken, tokenDigest } from "./session.ts";
import { laneCFixture, sampleJpeg } from "./uploads.test-support.ts";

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

test("a revoked contact can no longer list or download the shared client update", async (t) => {
	const f = await laneCFixture(t);
	const {
		rows: [snapshot],
	} = await f.db.query<{ id: string }>(
		`
		insert into playbook_snapshot
			(deal_id, prepared_by_user_id, content, input_hash, released_by_user_id, released_at)
		values ($1, $2, 'Completed' || chr(10) || '- Example toured three suites' || chr(10), repeat('a', 64), $2, statement_timestamp())
		returning id
	`,
		[f.deal, f.owner],
	);
	assert.ok(snapshot);
	const release = await f.partner("sharing/releases", {
		method: "POST",
		body: JSON.stringify({ kind: "client_copy", subject: snapshot.id }),
	});
	assert.equal(release.status, 201);
	const { id } = await release.json<{ id: string }>();
	const file = `/files/${id}`;
	const documents = `/deals/${f.deal}/documents`;
	const shared = await f.client(file);
	assert.equal(shared.status, 200);
	assert.match(await shared.text(), /Example toured three suites/);
	assert.equal((await f.client(file, {}, "other")).status, 200);

	await f.db.query(
		"update portal_enrollment set revoked_at = now() where deal_id = $1 and party_id = $2",
		[f.deal, f.other],
	);
	await f.db.query(
		"update portal_contact set revoked_at = now() where party_id = $1",
		[f.member],
	);
	for (const who of ["member", "other"] as const) {
		for (const [path, method] of [
			[documents, "GET"],
			[file, "GET"],
			[file, "HEAD"],
		] as const) {
			const refused = await f.client(path, { method }, who);
			assert.equal(refused.status, 303);
			assert.equal(refused.headers.get("location"), "/sign-in");
			assert.equal(await refused.text(), "");
		}
	}
});

test("shared documents offer a thumbnail only for raster images", async (t) => {
	const f = await laneCFixture(t);
	const shared = [
		["Example suite.jpg", "IMAGE/JPEG"],
		["Example plan.png", "image/png; charset=binary"],
		["Example logo.svg", "image/svg+xml"],
	] as const;
	await f.db.query("begin; set local engine.job = 'old_system'");
	const { rows } = await f.db.query<{ release_id: string; name: string }>(
		`
		with doc as (
			insert into document (deal_id, kind, name, r2_key, r2_bucket, content_type, bytes, sha256)
			select $1, 'other', name, 'example/' || name, 'deal_documents', mime, 6, repeat('b', 64)
			from unnest($3::text[], $4::text[]) as file(name, mime)
			returning id, name
		), release as (
			insert into portal_release (deal_id, kind, subject_id, released_by)
			select $1, 'document_version', id, $2 from doc
			returning id, subject_id
		)
		select release.id as release_id, doc.name from release join doc on doc.id = release.subject_id
	`,
		[
			f.deal,
			f.owner,
			shared.map(([name]) => name),
			shared.map(([, mime]) => mime),
		],
	);
	await f.db.query("commit");
	const {
		rows: [snapshot],
	} = await f.db.query<{ id: string }>(
		`
		insert into playbook_snapshot
			(deal_id, prepared_by_user_id, content, input_hash, released_by_user_id, released_at)
		values ($1, $2, 'Example copy', repeat('a', 64), $2, '2030-01-02T18:00:00Z')
		returning id
	`,
		[f.deal, f.owner],
	);
	assert.ok(snapshot);
	const release = await f.partner("sharing/releases", {
		method: "POST",
		body: JSON.stringify({ kind: "client_copy", subject: snapshot.id }),
	});
	assert.equal(release.status, 201);
	const copy = (await release.json<{ id: string }>()).id;
	const released = new Map(rows.map((row) => [row.name, row.release_id]));
	const file = (name: string) => `/files/${released.get(name)}`;

	const { documents } = await (
		await f.client(`/deals/${f.deal}/documents`)
	).json<{
		documents: { release_id: string; thumbnail_url: string | null }[];
	}>();

	const thumbnails = new Map(
		documents.map((doc) => [doc.release_id, doc.thumbnail_url]),
	);
	assert.deepEqual(Object.fromEntries(thumbnails), {
		[f.fileRelease]: null,
		[copy]: null,
		[String(released.get("Example suite.jpg"))]: file("Example suite.jpg"),
		[String(released.get("Example plan.png"))]: file("Example plan.png"),
		[String(released.get("Example logo.svg"))]: null,
	});
});

test("a partner preview offers thumbnails it can open inside the preview", async (t) => {
	const f = await laneCFixture(t);
	const preview = randomToken(32);
	const [photo, release] = [randomUUID(), randomUUID()];
	await f.db.query(`
		begin; set local engine.job = 'old_system';
		insert into document (id, deal_id, kind, name, r2_key, r2_bucket, content_type, bytes, sha256)
			values ('${photo}', '${f.deal}', 'other', 'Example suite.jpg', 'example/suite', 'deal_documents',
				'image/jpeg', ${sampleJpeg.length}, repeat('b', 64));
		insert into portal_release (id, deal_id, kind, subject_id, released_by)
			values ('${release}', '${f.deal}', 'document_version', '${photo}', '${f.owner}');
		insert into doctorcre_auth."user" (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
			values ('fixture-preview-user', '${f.owner}', 'Example broker', 'broker@example.test', true, now(), now());
		insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
			values ('fixture-preview-account', 'fixture-preview-user', 'google', 'fixture-google-preview', now(), now());
		insert into doctorcre_auth.session (id, "userId", token, origin, "csrfToken", "googleAuthenticatedAt",
			"createdAt", "updatedAt", "expiresAt")
			values ('fixture-preview-session', 'fixture-preview-user', gen_random_uuid(), 'https://app.example.test',
				gen_random_uuid(), now(), now(), now(), now() + interval '30 minutes');
		insert into portal_session (digest, kind, party_id, deal_id, partner_user_id, partner_session_ref, expires_at)
			values ('${await tokenDigest(preview)}', 'preview', '${f.member}', '${f.deal}', '${f.owner}', 'fixture-preview-session', now() + interval '30 minutes');
		commit;
	`);
	f.r2.objects.set("example/suite", { data: sampleJpeg, mime: "image/jpeg" });
	const { env } = await f.context("/", {});
	const open = (path: string) =>
		routePortal(
			new Request(`${env.CLIENT_PORTAL_ORIGIN}${path}`, {
				headers: { Cookie: `${cookieNames.preview}=${preview}` },
			}),
			env,
			() => {},
		);

	const { documents } = await (
		await open(`/preview/deals/${f.deal}/documents`)
	).json<{
		documents: { release_id: string; thumbnail_url: string | null }[];
	}>();
	const thumbnail = documents.find(
		(document) => document.release_id === release,
	)?.thumbnail_url;
	assert.equal(thumbnail, `/preview/files/${release}`);
	const image = await open(String(thumbnail));
	assert.equal(image.status, 200);
	assert.equal(image.headers.get("content-type"), "image/jpeg");
	assert.deepEqual(Buffer.from(await image.arrayBuffer()), sampleJpeg);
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
	const { bucket, objects } = f.r2;
	const calls: { method: string; key: string; transactions: number }[] = [];
	async function observe(method: string, key: string) {
		const { rows } = await f.db.query<{ count: number }>(
			`select count(*)::int as count from pg_stat_activity
			 where datname = current_database() and pid <> pg_backend_pid()
			 and xact_start is not null and backend_type = 'client backend'`,
		);
		const row = rows[0];
		assert.ok(row);
		calls.push({ method, key, transactions: row.count });
	}
	const headObject = bucket.head.bind(bucket);
	t.mock.method(bucket, "head", async (key: string) => {
		await observe("head", key);
		return headObject(key);
	});
	const getObject = bucket.get.bind(bucket);
	t.mock.method(bucket, "get", async (key: string, options?: R2GetOptions) => {
		await observe("get", key);
		return getObject(key, options);
	});
	await f.db.query("set engine.job = 'old_system'");
	await f.db.query(
		`insert into document (deal_id, kind, name, r2_key, r2_bucket, content_type, bytes, sha256, version, supersedes_id)
		 select document.deal_id, document.kind, 'Replacement.pdf', 'example/replacement', r2_bucket,
			content_type, 3, repeat('b', 64), 2, subject_id
		 from portal_release join document on document.id = subject_id where portal_release.id = $1`,
		[f.fileRelease],
	);
	objects.set("example/replacement", { data: Buffer.from("new") });

	const path = `/files/${f.fileRelease}`;
	const response = await f.client(path);
	assert.equal(response.status, 200);
	assert.equal(await response.text(), "abcdef");
	assert.equal(response.headers.get("x-content-type-options"), "nosniff");
	assert.equal(response.headers.get("cache-control"), "private, no-store");
	assert.equal(response.headers.get("content-type"), "application/pdf");
	assert.equal(response.headers.get("content-length"), "6");
	assert.equal(response.headers.get("accept-ranges"), "bytes");
	assert.equal(
		response.headers.get("content-security-policy"),
		"sandbox; default-src 'none'",
	);
	assert.ok(response.headers.get("x-portal-csrf"));
	assert.equal(
		response.headers.get("content-disposition"),
		"attachment; filename=\"Ex_mple report.pdf\"; filename*=UTF-8''Ex%C3%A4mple%20report.pdf",
	);
	const range = await f.client(path, { headers: { Range: "bytes=1-3" } });
	assert.equal(range.status, 206);
	assert.equal(range.headers.get("content-range"), "bytes 1-3/6");
	assert.equal(range.headers.get("content-length"), "3");
	assert.equal(await range.text(), "bcd");
	const unsatisfiable = await f.client(path, {
		headers: { Range: "bytes=9-" },
	});
	assert.equal(unsatisfiable.status, 416);
	assert.equal(unsatisfiable.headers.get("content-range"), "bytes */6");
	assert.equal(unsatisfiable.headers.get("x-portal-csrf"), null);
	const fullHead = await f.client(path, { method: "HEAD" });
	assert.equal(fullHead.status, 200);
	assert.deepEqual([...fullHead.headers], [...response.headers]);
	assert.equal(await fullHead.text(), "");
	const head = await f.client(path, {
		method: "HEAD",
		headers: { Range: "bytes=-2" },
	});
	assert.equal(head.status, 206);
	assert.equal(head.headers.get("content-range"), "bytes 4-5/6");
	assert.equal(await head.text(), "");

	const photo = await f.client(`/files/${f.propertyRelease}?photo=1`);
	assert.equal(photo.status, 200);
	assert.equal(photo.headers.get("content-type"), "image/png");
	assert.equal(photo.headers.get("content-disposition"), null);
	await photo.arrayBuffer();

	await f.db.query(
		`insert into deal_party (deal_id, party_id, role) values ($1, $2, 'client_contact')`,
		[f.siblingDeal, f.other],
	);
	await f.db.query(
		`insert into portal_enrollment (deal_id, party_id, deal_party_role, enrolled_by)
		 values ($1, $2, 'client_contact', $3)`,
		[f.siblingDeal, f.other, f.owner],
	);
	await f.db.query(
		"update portal_enrollment set revoked_at = now() where deal_id = $1 and party_id = $2",
		[f.deal, f.other],
	);
	assert.equal((await f.client(path, {}, "other")).status, 404);

	objects.delete("example/shared");
	const missing = await f.client(path);
	assert.equal(missing.status, 404);
	assert.equal(missing.headers.get("x-portal-csrf"), null);
	assert.equal((await f.client(path, { method: "HEAD" })).status, 404);

	await f.db.query(
		"update portal_release set withdrawn_at = now() where id = $1",
		[f.fileRelease],
	);
	assert.equal(
		(await f.client(path, { headers: { Range: "bytes=0-" } })).status,
		404,
	);
	assert.deepEqual(calls, [
		...["get", "head", "get", "head", "head", "head"].map((method) => ({
			method,
			key: "example/shared",
			transactions: 0,
		})),
		{ method: "get", key: "example/photo", transactions: 0 },
		{ method: "get", key: "example/shared", transactions: 0 },
		{ method: "head", key: "example/shared", transactions: 0 },
	]);
});
