import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { laneCFixture, samplePdf } from "./uploads.test-support.ts";

type Fixture = Awaited<ReturnType<typeof laneCFixture>>;

const review = (decision: "accepted" | "needs_reupload") => ({
	method: "POST",
	headers: { "Content-Type": "application/json" },
	body: JSON.stringify(
		decision === "accepted"
			? { decision }
			: { decision, note: "Please include all pages" },
	),
});

const upload = (f: Fixture, pdf = samplePdf()) =>
	f.client(
		`/deals/${f.deal}/requests/${f.request}/upload?attempt=${randomUUID()}&extension=pdf`,
		{
			method: "POST",
			headers: { "Content-Type": "application/pdf" },
			body: Uint8Array.from(pdf),
		},
	);

async function uploaded(f: Fixture) {
	const response = await upload(f);
	assert.equal(response.status, 201);
	await f.pending();
	return (await response.json<{ upload_id: string }>()).upload_id;
}

// The test session holds the request row so racing writers queue behind it in order.
async function holdRequest(f: Fixture) {
	await f.db.query("begin");
	await f.db.query(
		"select from portal_document_request where id = $1 for update",
		[f.request],
	);
	return () => f.db.query("rollback");
}

async function lockWaiters(f: Fixture, count: number) {
	for (let tries = 0; ; tries++) {
		const { rows } = await f.db.query<{ waiting: number }>(
			`select count(distinct pid)::int as waiting from pg_locks where not granted
			and (transactionid = pg_current_xact_id()::xid or (locktype = 'tuple'
				and database = (select oid from pg_database where datname = current_database())))`,
		);
		if (rows[0]?.waiting === count) return;
		assert.ok(tries < 10_000, `${count} sessions wait for the request`);
	}
}

async function coupledState(f: Fixture) {
	const { rows: requests } = await f.db.query<{ state: string }>(
		"select state from portal_document_request where id = $1",
		[f.request],
	);
	const { rows: uploads } = await f.db.query<{
		id: string;
		state: string;
		filed: boolean;
	}>(
		`select id, state, document_id is not null as filed
		from portal_upload where request_id = $1 order by created_at, id`,
		[f.request],
	);
	return { request: requests[0]?.state, uploads };
}

test("an accept and a re-upload request racing on one file settle it once", async (t) => {
	const f = await laneCFixture(t);
	const file = await uploaded(f);
	const answers = await Promise.all(
		(["accepted", "needs_reupload"] as const).map(async (decision) => {
			const response = await f.partner(
				`requests/${file}/review`,
				review(decision),
			);
			return { decision, status: response.status };
		}),
	);
	const won = answers.filter(({ status }) => status === 200);
	assert.equal(won.length, 1, JSON.stringify(answers));
	assert.deepEqual(
		answers.filter(({ status }) => status !== 200).map(({ status }) => status),
		[404],
	);
	const decision = won[0]?.decision;
	const state = await coupledState(f);
	assert.deepEqual(state, {
		request: decision === "accepted" ? "accepted" : "requested",
		uploads: [{ id: file, state: decision, filed: decision === "accepted" }],
	});
	const { rows } = await f.db.query(
		"select id from document where r2_key like 'portal-quarantine/%'",
	);
	assert.equal(rows.length, decision === "accepted" ? 1 : 0);
});

test("two new uploads racing on one open request record only one for review", async (t) => {
	const f = await laneCFixture(t);
	const release = await holdRequest(f);
	const racing = Promise.all([upload(f), upload(f)]);
	try {
		await lockWaiters(f, 2);
	} finally {
		await release();
	}
	const answers = await racing;
	await f.pending();
	assert.deepEqual(answers.map(({ status }) => status).sort(), [201, 404]);
	const state = await coupledState(f);
	assert.equal(state.request, "in_review");
	assert.deepEqual(
		state.uploads.map(({ state }) => state),
		["in_review"],
	);
});

test("a late accept of a returned file loses to the client's re-upload", async (t) => {
	const f = await laneCFixture(t);
	const old = await uploaded(f);
	const returned = await f.partner(
		`requests/${old}/review`,
		review("needs_reupload"),
	);
	assert.equal(returned.status, 200);
	const release = await holdRequest(f);
	const reuploading = upload(f, samplePdf("/Example true"));
	let accepting: ReturnType<typeof f.partner>;
	try {
		await lockWaiters(f, 1);
		accepting = f.partner(`requests/${old}/review`, review("accepted"));
		await lockWaiters(f, 2);
	} finally {
		await release();
	}
	const [lateAccept, reupload] = await Promise.all([accepting, reuploading]);
	await f.pending();
	assert.equal(lateAccept.status, 404);
	assert.equal(reupload.status, 201);
	const { upload_id: current } = await reupload.json<{ upload_id: string }>();
	assert.deepEqual(await coupledState(f), {
		request: "in_review",
		uploads: [
			{ id: old, state: "needs_reupload", filed: false },
			{ id: current, state: "in_review", filed: false },
		],
	});
});
