import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, type TestContext, test } from "node:test";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, request, save } = doorTest();
const user = { user: "example-partner" };
const partner = randomUUID();
const person = randomUUID();
const company = randomUUID();
const noLeases = randomUUID();
const nonClient = randomUUID();
const property = randomUUID();
const signedLease = randomUUID();
const leaseWithoutTerms = randomUUID();
const unrelatedLease = randomUUID();
const previouslyLostLease = randomUUID();
const renewedLease = randomUUID();
const document = randomUUID();
const renewalDeal = randomUUID();
const lostDeal = randomUUID();
const importedLostDeal = randomUUID();
const wonDeal = randomUUID();
const search = "parties/search?query=EXAMPLE&role=client";
const leases = (client: string) => `clients/${client}/leases`;
const endingLeases = "leases-ending";
const decisions = "lease-decisions";
const proposals = "lease-date-proposals";

before(async () => {
	await setup();
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into role values ('client', 'Client');
		insert into how_found values ('referral', 'Referral');
		insert into phase values ('research', 'Research'), ('dead', 'Dead'), ('closed', 'Closed');
		insert into deal_reason values ('renewal', 'Renewal');
		insert into party (id, kind, name, how_found) values
			('${partner}', 'person', 'Example Partner', null),
			('${person}', 'person', 'Example Reed', 'referral'),
			('${company}', 'company', 'Example Birch Clinic', 'referral'),
			('${noLeases}', 'person', 'Other Client', 'referral'),
			('${nonClient}', 'company', 'Example Outside Tenant', null);
		insert into party (kind, name)
			select 'company', 'Example A Nonclient ' || n from generate_series(1, 25) n;
		insert into app_user (id, slug) values ('${partner}', '${user.user}');
		insert into party_role (party_id, role)
		values ('${person}', 'client'), ('${company}', 'client'), ('${noLeases}', 'client');
		insert into property (id, address) values ('${property}', '10 Example Road');
		insert into lease (id, party_id, property_id) values
			('${signedLease}', '${person}', '${property}'),
			('${leaseWithoutTerms}', '${person}', '${property}'),
			('${unrelatedLease}', '${company}', '${property}'),
			('${previouslyLostLease}', '${company}', '${property}'),
			('${renewedLease}', '${company}', '${property}'),
			(gen_random_uuid(), '${nonClient}', '${property}');
		insert into document (id, name, r2_key, r2_bucket, content_type)
		values ('${document}', 'Example lease', 'example-lease', 'deal_documents', 'application/pdf');
		insert into lease_version (lease_id, version, document_id, expiration_on)
		values ('${signedLease}', 1, '${document}', '2030-06-01'),
			('${signedLease}', 2, '${document}', '2031-06-01');
		insert into deal (id, name, owner_user_id, reason, renews_lease_id, created_at) values
			('${renewalDeal}', 'Example Later Renewal', '${partner}', 'renewal', '${signedLease}', '2026-01-01'),
			(gen_random_uuid(), 'Example Earlier Renewal', '${partner}', 'renewal', '${signedLease}', '2025-01-01'),
			('${lostDeal}', 'Example Newer Lost Renewal', '${partner}', 'renewal', '${signedLease}', '2026-02-01'),
			('${importedLostDeal}', 'Example Imported Lost Renewal', '${partner}', 'renewal', '${previouslyLostLease}', '2026-01-01'),
			('${wonDeal}', 'Example Won Renewal', '${partner}', 'renewal', '${renewedLease}', '2026-01-01');
		insert into deal_phase_change (deal_id, happened_at, phase, reason) values
			('${renewalDeal}', '2026-01-01', 'research', null),
			('${lostDeal}', '2026-02-01', 'research', null),
			('${lostDeal}', '2026-03-01', 'dead', 'Example tenant withdrew'),
			('${wonDeal}', '2026-02-01', 'closed', null);
		insert into imported_deal_board (deal_id, phase, outcome)
		values ('${importedLostDeal}', 'research', 'lost'), ('${renewalDeal}', 'research', 'lost');
		commit;`);
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});

test("finds person and company clients by name before applying the result limit", async () => {
	assert.partialDeepStrictEqual(await save(user, search, {}, "GET"), [
		200,
		{
			ok: true,
			schema_version: "party-search.v1",
			parties: [
				{ id: company, display_name: "Example Birch Clinic", kind: "company" },
				{ id: person, display_name: "Example Reed", kind: "person" },
			],
		},
	]);
});

test("lists the selected client's leases with the latest expiration and accepts their IDs on save", async () => {
	const result = await request(user, leases(person), { method: "GET" });
	assert.equal(result.status, 200);
	const choices: unknown = await result.json();
	assert.deepEqual(choices, [
		{
			lease_id: signedLease,
			address: "10 Example Road",
			expiration_on: "2031-06-01",
			renewed_by: { deal_id: renewalDeal, name: "Example Later Renewal" },
		},
		{
			lease_id: leaseWithoutTerms,
			address: "10 Example Road",
			expiration_on: null,
			renewed_by: null,
		},
	]);
	assert.deepEqual(await save(user, leases(noLeases), {}, "GET"), [200, []]);
	assert.deepEqual(await save(user, leases(nonClient), {}, "GET"), [200, []]);

	// The successor case remains valid at the save door.
	for (const lease_id of [signedLease, leaseWithoutTerms, unrelatedLease]) {
		const [status, body] = await save(user, "deals", {
			idempotency_key: randomUUID(),
			client_id: person,
			renews_lease_id: lease_id,
			name: `Example Renewal ${lease_id}`,
			owner: user.user,
			phase: "research",
			reason: "renewal",
		});
		assert.equal(status, 201, JSON.stringify(body));
		if (lease_id === signedLease) {
			const dates = await db.query(
				"select kind, due_on::text, status from critical_date where deal_id = $1 order by kind",
				[body.deal_id],
			);
			assert.deepEqual(dates.rows, [
				{ kind: "lease_end", due_on: "2031-06-01", status: "proposed" },
			]);
		}
	}
});

test("the lease picker skips lost renewals and still names a closed won renewal", async () => {
	const result = await save(user, leases(company), {}, "GET");
	assert.partialDeepStrictEqual(result, [
		200,
		[{ lease_id: previouslyLostLease, renewed_by: null }],
	]);
	assert.partialDeepStrictEqual(result, [
		200,
		[
			{
				lease_id: renewedLease,
				renewed_by: { deal_id: wonDeal, name: "Example Won Renewal" },
			},
		],
	]);
});

test("Timeline lease endings use Central bounds, current notices and the exact open renewal", async (t) => {
	const tenant = randomUUID();
	const startsWindow = randomUUID();
	const endsWindow = randomUUID();
	const justBefore = randomUUID();
	const justAfter = randomUUID();
	const superseded = randomUUID();
	const successorLease = randomUUID();
	const signedRenewal = randomUUID();
	const priorVersion = randomUUID();
	const currentVersion = randomUUID();
	const upperVersion = randomUUID();
	const laterWon = randomUUID();
	const laterLost = randomUUID();
	const copiedLoss = randomUUID();
	const upperWon = randomUUID();
	const [earlierTie, latestOpen] = [randomUUID(), randomUUID()].sort();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name, how_found)
		values ('${tenant}', 'company', 'Timeline Tenant Fixture', 'referral');
		insert into party_role (party_id, role) values ('${tenant}', 'client');
		insert into lease (id, party_id, property_id)
		select id, '${tenant}', '${property}' from unnest(array[
			'${startsWindow}', '${endsWindow}', '${justBefore}', '${justAfter}', '${superseded}'
		]::uuid[]) id;
		insert into lease_version (id, lease_id, version, document_id, expiration_on) values
			('${priorVersion}', '${startsWindow}', 1, '${document}', '2028-02-28'),
			('${currentVersion}', '${startsWindow}', 2, '${document}', '2028-02-29'),
			('${upperVersion}', '${endsWindow}', 1, '${document}', '2030-02-28'),
			(gen_random_uuid(), '${justBefore}', 1, '${document}', '2028-02-28'),
			(gen_random_uuid(), '${justAfter}', 1, '${document}', '2030-03-01'),
			(gen_random_uuid(), '${superseded}', 1, '${document}', '2028-06-01');
		insert into lease_option (lease_version_id, number, kind, notice_on, terms) values
			('${priorVersion}', 1, 'renewal', '2027-08-01', 'Example old notice'),
			('${currentVersion}', 2, 'renewal', '2027-09-01', 'Example other renewal notice'),
			('${currentVersion}', 1, 'expansion', '2027-11-01', 'Example expansion notice');
		insert into deal (id, name, owner_user_id, reason, renews_lease_id, created_at) values
			('${earlierTie}', 'Example Tied Open Renewal', '${partner}', 'renewal', '${startsWindow}', '2026-01-01'),
			('${latestOpen}', 'Example Latest Open Renewal', '${partner}', 'renewal', '${startsWindow}', '2026-01-01'),
			('${laterWon}', 'Example Newer Won Renewal', '${partner}', 'renewal', '${startsWindow}', '2026-02-01'),
			('${laterLost}', 'Example Newer Lost Renewal', '${partner}', 'renewal', '${startsWindow}', '2026-03-01'),
			('${copiedLoss}', 'Example Newer Copied Loss', '${partner}', 'renewal', '${startsWindow}', '2026-04-01'),
			('${upperWon}', 'Example Only Won Renewal', '${partner}', 'renewal', '${endsWindow}', '2026-05-01'),
			('${signedRenewal}', 'Example Renewal With A Signed Lease', '${partner}', 'renewal', '${superseded}', '2026-05-01');
		insert into deal_phase_change (deal_id, happened_at, phase, reason) values
			('${latestOpen}', '2026-01-02', 'research', null),
			('${laterWon}', '2026-02-02', 'closed', null),
			('${laterLost}', '2026-03-02', 'dead', 'Example tenant withdrew'),
			('${copiedLoss}', '2026-04-02', 'research', null),
			('${upperWon}', '2026-05-02', 'closed', null);
		insert into imported_deal_board (deal_id, phase, phase_at, outcome)
		values ('${copiedLoss}', 'research', '2026-04-02', 'lost');
		insert into deal_party (deal_id, party_id, role) values ('${signedRenewal}', '${tenant}', 'client');
		insert into deal_property (deal_id, property_id) values ('${signedRenewal}', '${property}');
		insert into lease (id, party_id, property_id, deal_id)
		values ('${successorLease}', '${tenant}', '${property}', '${signedRenewal}');
		insert into lease_version (lease_id, version, document_id, expiration_on)
		values ('${successorLease}', 1, '${document}', '2035-06-01');
		commit;`);
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2028-03-01T05:59:59Z"),
	});
	const expected = {
		tenant_party_id: tenant,
		tenant_name: "Timeline Tenant Fixture",
		property_id: property,
		property_name: null,
		address: "10 Example Road",
	};
	const upper = {
		...expected,
		lease_id: endsWindow,
		lease_version_id: upperVersion,
		expiration_on: "2030-02-28",
		option_notice_days: [],
		renewed_by: null,
	};
	assert.deepEqual(await save(user, endingLeases, {}, "GET"), [
		200,
		[
			{
				...expected,
				lease_id: startsWindow,
				lease_version_id: currentVersion,
				expiration_on: "2028-02-29",
				option_notice_days: ["2027-11-01", "2027-09-01"],
				renewed_by: {
					deal_id: latestOpen,
					name: "Example Latest Open Renewal",
				},
			},
			upper,
		],
	]);
	t.mock.timers.setTime(Date.parse("2028-03-01T06:00:00Z"));
	assert.partialDeepStrictEqual(await save(user, endingLeases, {}, "GET"), [
		200,
		[upper, { lease_id: justAfter, expiration_on: "2030-03-01" }],
	]);
	assert.deepEqual(
		await save(user, `${decisions}?lease_id=${superseded}`, {}, "GET"),
		[200, []],
	);
	assert.partialDeepStrictEqual(
		await save(user, `${decisions}?lease_id=${endsWindow}`, {}, "GET"),
		[200, [{ notice_on: null, renewed_by: { deal_id: upperWon } }]],
	);
	const renewal = {
		idempotency_key: randomUUID(),
		client_id: person,
		renews_lease_id: endsWindow,
		name: "Example Successor Tenant Renewal",
		owner: user.user,
		phase: "research",
		reason: "renewal",
	};
	const [created, receipt] = await save(user, "deals", renewal);
	assert.equal(created, 201, JSON.stringify(receipt));
	assert.deepEqual(
		(
			await db.query(
				`select d.renews_lease_id, dp.party_id as client_id
		from deal d join deal_party dp on dp.deal_id = d.id and dp.role = 'client'
		where d.id = $1`,
				[receipt.deal_id],
			)
		).rows,
		[{ renews_lease_id: endsWindow, client_id: person }],
	);
	assert.partialDeepStrictEqual(
		await save(user, "deals", {
			...renewal,
			idempotency_key: randomUUID(),
			renews_lease_id: randomUUID(),
			name: "Example Unavailable Source Renewal",
		}),
		[
			422,
			{
				error: "database_refused_the_statement",
				rule: "deal_renews_lease_id_fkey",
			},
		],
	);
});

test("requires sign-in and checks lookup arguments", async () => {
	for (const path of [
		search,
		leases(person),
		endingLeases,
		decisions,
		proposals,
	]) {
		const response = await request(user, path, {
			method: "GET",
			headers: { Cookie: "" },
		});
		assert.equal(response.status, 401);
	}
	for (const path of [
		"parties/search?query=Example&role=vendor",
		`${search}&role=client`,
		`${leases(person)}?lease_id=${unrelatedLease}`,
		`${endingLeases}?as_of=2028-02-29`,
		`${decisions}?lease_id=wrong`,
		`${proposals}?deal_id=${wonDeal}`,
	]) {
		assert.equal((await request(user, path, { method: "GET" })).status, 400);
	}
	assert.equal(
		(await request(user, leases("wrong"), { method: "GET" })).status,
		404,
	);
});

test("renewal decisions follow the current notice, enforce review and leave dates proposed", async (t) => {
	const lease = randomUUID();
	const original = randomUUID();
	const amended = randomUUID();
	const path = `${decisions}?lease_id=${lease}`;
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2027-01-01T12:00:00Z"),
	});
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into deal_kind (slug,label) values ('lease','Lease') on conflict do nothing;
		insert into lease (id,party_id,property_id) values ('${lease}','${company}','${property}');
		insert into lease_version (id,lease_id,version,document_id,expiration_on)
		values ('${original}','${lease}',1,'${document}','2029-07-01');
		insert into lease_option (lease_version_id, number, kind, notice_on, terms) values
			('${original}',1,'renewal','2026-12-31','Expired notice'),
			('${original}',2,'expansion','2027-01-09','Other option'),
			('${original}',3,'renewal','2027-04-10','Later option'),
			('${original}',4,'renewal','2027-03-02','Next renewal');
		commit;`);
	const [status, rows] = await save(user, path, {}, "GET");
	assert.equal(status, 200);
	assert.deepEqual(rows, [
		{
			lease_id: lease,
			lease_version_id: original,
			tenant_party_id: company,
			tenant_name: "Example Birch Clinic",
			address: "10 Example Road",
			expiration_on: "2029-07-01",
			notice_on: "2027-03-02",
			days_left: 60,
			renewed_by: null,
		},
	]);
	const review = {
		idempotency_key: randomUUID(),
		client_id: company,
		kind: "lease",
		reason: "renewal",
		owner: user.user,
		phase: "research",
		name: "Example reviewed renewal",
		renews_lease_id: lease,
		seen_lease_version_id: original,
	};
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into lease_version (id,lease_id,version,document_id,expiration_on)
			values ('${amended}','${lease}',2,'${document}','2028-01-01');
		commit;`);
	assert.equal((await save(user, "deals", review))[0], 409);
	assert.partialDeepStrictEqual(await save(user, path, {}, "GET"), [
		200,
		[{ notice_on: null, lease_version_id: amended }],
	]);
	const current = {
		...review,
		seen_lease_version_id: amended,
		idempotency_key: randomUUID(),
	};
	assert.equal(
		(await save(user, "deals", { ...current, client_id: person }))[0],
		409,
	);
	const [created, answer] = await save(user, "deals", current);
	assert.equal(created, 201, JSON.stringify(answer));
	assert.partialDeepStrictEqual(await save(user, "deals", current), [
		200,
		{ deal_id: answer.deal_id },
	]);
	assert.partialDeepStrictEqual(await save(user, path, {}, "GET"), [
		200,
		[{ renewed_by: { deal_id: answer.deal_id } }],
	]);
	assert.equal(
		(
			await save(user, "deals", { ...current, idempotency_key: randomUUID() })
		)[0],
		409,
	);
	assert.deepEqual(
		(
			await db.query(
				"select kind, status from critical_date where deal_id=$1",
				[answer.deal_id],
			)
		).rows,
		[{ kind: "lease_end", status: "proposed" }],
	);
});

async function endingLease(t: TestContext, version: string) {
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2027-01-01T12:00:00Z"),
	});
	const lease = randomUUID();
	const source = randomUUID();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into deal_kind (slug,label) values ('lease','Lease') on conflict do nothing;
		insert into deal (id,name,owner_user_id) values ('${source}','Example source ${source}','${partner}');
		insert into deal_party (deal_id,party_id,role) values ('${source}','${company}','client');
		insert into deal_property (deal_id,property_id) values ('${source}','${property}');
		insert into lease (id,party_id,property_id,deal_id) values ('${lease}','${company}','${property}','${source}');
		insert into lease_version (id,lease_id,version,document_id,expiration_on)
		values ('${version}','${lease}',1,'${document}','2028-06-01');
		commit;`);
	return { lease, source };
}

const renewalRequest = (lease: string, seen?: string) => {
	const idempotency_key = randomUUID();
	return {
		idempotency_key,
		client_id: company,
		kind: "lease",
		reason: "renewal",
		owner: user.user,
		phase: "research",
		name: `Example racing renewal ${idempotency_key}`,
		renews_lease_id: lease,
		...(seen && { seen_lease_version_id: seen }),
	};
};

// Returns once `count` sessions in this database wait on a lock, or false if a save finished first.
async function lockWaiters(count: number, saves: Promise<unknown>[]) {
	let settled = false;
	for (const pending of saves)
		void pending.then(
			() => {
				settled = true;
			},
			() => {
				settled = true;
			},
		);
	while (!settled) {
		// Activity rows are otherwise cached for the rest of the open transaction.
		await db.query("select pg_stat_clear_snapshot()");
		const { rows } = await db.query<{ waiting: number }>(
			`select count(*)::int as waiting from pg_stat_activity
			where datname = current_database() and wait_event_type = 'Lock'`,
		);
		if ((rows[0]?.waiting ?? 0) >= count) return true;
	}
	return false;
}

async function renewalsOf(lease: string) {
	const { rows } = await db.query<{ due_on: string }>(
		`select to_char(c.due_on, 'YYYY-MM-DD') as due_on from deal d
		left join critical_date c on c.deal_id = d.id and c.kind = 'lease_end'
		where d.renews_lease_id = $1 order by d.created_at`,
		[lease],
	);
	return rows.map(({ due_on }) => due_on);
}

test("a reviewed renewal refuses an ordinary renewal saved while it waited", async (t) => {
	const version = randomUUID();
	const { lease } = await endingLease(t, version);
	await db.query("begin");
	const pending: ReturnType<typeof save>[] = [];
	try {
		await db.query("select from party where id = $1 for update", [company]);
		const ordinary = save(user, "deals", renewalRequest(lease));
		pending.push(ordinary);
		assert.ok(await lockWaiters(1, pending), "The ordinary save did not wait");
		pending.push(save(user, "deals", renewalRequest(lease, version)));
		assert.ok(await lockWaiters(2, pending), "The reviewed save did not wait");
	} finally {
		await db.query("rollback");
	}
	const answers = await Promise.all(pending);
	assert.deepEqual(
		answers.map(([status, body]) => [status, body.error]),
		[
			[201, undefined],
			[409, "version_conflict"],
		],
	);
	assert.deepEqual(await renewalsOf(lease), ["2028-06-01"]);
});

test("a reviewed renewal refuses a lease amendment saved while it waited", async (t) => {
	const version = randomUUID();
	const { lease, source } = await endingLease(t, version);
	// Lease intake locks the source deal, then adds the version.
	await db.query(`begin;
		set local engine.job = 'old_system';
		select from deal where id = '${source}' for no key update;
		insert into lease_version (lease_id,version,document_id,expiration_on)
		values ('${lease}',2,'${document}','2027-10-01');`);
	const reviewed = save(user, "deals", renewalRequest(lease, version));
	try {
		assert.ok(
			await lockWaiters(1, [reviewed]),
			"The reviewed save did not wait",
		);
		await db.query("commit");
	} finally {
		await db.query("rollback");
	}
	assert.partialDeepStrictEqual(await reviewed, [
		409,
		{ error: "version_conflict" },
	]);
	assert.deepEqual(await renewalsOf(lease), []);
});

test("closed won deals without a saved lease propose their filed lease dates", async () => {
	const reader = { user: "example-account-partner" };
	const client = randomUUID();
	const deal = (name: string): { id: string; name: string } => ({
		id: randomUUID(),
		name,
	});
	const extracted = deal("Example Extracted Lease Deal");
	const scanned = deal("Example Scanned Lease Deal");
	const unread = deal("Example Unread Amendment Deal");
	const readOther = deal("Example Read Other File Deal");
	const confirmed = deal("Example Confirmed Lease Deal");
	const open = deal("Example Open Lease Deal");
	const lost = deal("Example Lost Lease Deal");
	const plainOther = deal("Example Plain Other File Deal");
	const won = [extracted, scanned, unread, readOther, confirmed, plainOther];
	const all = [...won, open, lost];
	const file = (kind: string) => ({ id: randomUUID(), kind });
	const files = new Map([
		[extracted, file("lease")],
		[scanned, file("lease")],
		[unread, file("amendment")],
		[readOther, file("other")],
		[confirmed, file("lease")],
		[open, file("lease")],
		[lost, file("lease")],
		[plainOther, file("other")],
	]);
	const earlier = randomUUID();
	const olderLease = randomUUID();
	const confirmedLease = randomUUID();
	const reading = (field: string, value: string) => ({
		field,
		value,
		page: 0,
		start: 0,
		end: 10,
		method: "pdf_text",
	});
	const grounded = (readings: object[]) =>
		JSON.stringify({ v: 1, readings, problems: [] });
	const pdfText = (document: string, dealId: string, status: string) => {
		const id = randomUUID();
		const pages = status === "produced" ? "{Example page}" : "{}";
		return {
			id,
			sql: `insert into document_extraction (id, deal_id, document_id, extracted_at, method,
				extractor_version, text_format_version, status, pages)
				values ('${id}', '${dealId}', '${document}', now(), 'pdf_text', 'pdf-v1', 'pages-v1',
				'${status}', '${pages}');`,
		};
	};
	const read = pdfText(
		files.get(extracted)?.id ?? "",
		extracted.id,
		"produced",
	);
	const blank = pdfText(files.get(scanned)?.id ?? "", scanned.id, "no_text");
	const other = pdfText(
		files.get(readOther)?.id ?? "",
		readOther.id,
		"produced",
	);
	const plain = pdfText(
		files.get(plainOther)?.id ?? "",
		plainOther.id,
		"produced",
	);
	const accountPartner = randomUUID();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into document_kind (slug, label) values ('lease', 'Lease'), ('amendment', 'Amendment'),
			('other', 'Other') on conflict do nothing;
		insert into party (id, kind, name, how_found) values
			('${client}', 'company', 'Example Dates Clinic', 'referral'),
			('${accountPartner}', 'person', 'Example Account Partner', null);
		insert into app_user (id, slug, is_account_partner)
		values ('${accountPartner}', '${reader.user}', true);
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into deal (id, name, owner_user_id) values
			${all.map(({ id, name }) => `('${id}', '${name}', '${partner}')`).join(",\n")};
		insert into deal_party (deal_id, party_id, role) values
			${all.map(({ id }) => `('${id}', '${client}', 'client')`).join(",\n")};
		insert into deal_property (deal_id, property_id) values ('${confirmed.id}', '${property}');
		insert into deal_phase_change (deal_id, happened_at, phase, reason) values
			${won.map(({ id }) => `('${id}', '2026-02-01', 'closed', null)`).join(",\n")},
			('${open.id}', '2026-02-01', 'research', null),
			('${lost.id}', '2026-02-01', 'dead', 'Example tenant withdrew');
		insert into document (id, deal_id, name, r2_key, content_type, sha256, bytes, kind, created_at) values
			('${earlier}', '${extracted.id}', 'Example draft lease.pdf', 'example/${earlier}',
				'application/pdf', repeat('c', 64), 42, 'lease', now() + interval '1 day'),
			${[...files]
				.filter(([owner]) => owner !== extracted)
				.map(
					([owner, { id, kind }]) =>
						`('${id}', '${owner.id}', 'Example ${kind} file.pdf', 'example/${id}', 'application/pdf',
						repeat('a', 64), 42, '${kind}', now())`,
				)
				.join(",\n")};
		insert into document (id, deal_id, name, r2_key, content_type, sha256, bytes, kind, version, supersedes_id)
		values ('${files.get(extracted)?.id}', '${extracted.id}', 'Example signed lease.pdf',
			'example/signed', 'application/pdf', repeat('b', 64), 43, 'lease', 2, '${earlier}');
		insert into document (id, deal_id, name, r2_key, content_type, sha256, bytes, kind, created_at)
		values ('${olderLease}', '${unread.id}', 'Example older lease.pdf', 'example/${olderLease}',
			'application/pdf', repeat('d', 64), 44, 'lease', now() - interval '1 day');
		${read.sql} ${blank.sql} ${other.sql} ${plain.sql}
		insert into document_extraction (deal_id, document_id, extracted_at, method, extractor_version,
			text_format_version, status, pages)
		values ('${scanned.id}', '${files.get(scanned)?.id}', now() + interval '1 hour', 'markdown', 'markdown-v1',
			'pages-v1', 'produced', '{Example page}'),
			('${scanned.id}', '${files.get(scanned)?.id}', now() - interval '1 hour', 'pdf_text', 'pdf-v0',
			'pages-v1', 'produced', '{Example page}');
		insert into document_extraction_projection (extraction_id, coverage, grounded) values
			('${read.id}', 'complete', '${grounded([
				reading("executed_on", "2025-01-15"),
				reading("commencement_on", "2025-03-01"),
				reading("expiration_on", "2035-02-28"),
			])}'),
			('${blank.id}', 'no_text', null),
			('${other.id}', 'partial', '${grounded([reading("expiration_on", "2031-06-30")])}'),
			('${plain.id}', 'complete', '${grounded([])}');
		insert into lease (id, party_id, property_id, deal_id)
		values ('${confirmedLease}', '${client}', '${property}', '${confirmed.id}');
		insert into lease_version (lease_id, version, document_id, expiration_on)
		values ('${confirmedLease}', 1, '${files.get(confirmed)?.id}', '2032-01-01');
		commit;`);

	const [status, body] = await save(reader, proposals, {}, "GET");
	assert.equal(status, 200, JSON.stringify(body));
	assert.equal(body.schema_version, "lease-date-proposals.v1");
	assert.ok(Array.isArray(body.items));
	const ours = new Set(all.map(({ id }) => id));
	const item = (
		owner: { id: string; name: string },
		document_name: string,
		extraction_status: string,
		read_dates: object = {
			executed_on: null,
			commencement_on: null,
			expiration_on: null,
		},
	) => {
		const document = files.get(owner);
		return {
			deal_id: owner.id,
			deal_name: owner.name,
			client_party_id: client,
			client_name: "Example Dates Clinic",
			document_id: document?.id,
			document_name,
			document_kind: document?.kind,
			extraction_status,
			read_dates,
			review_href: `/deals?deal=${owner.id}`,
		};
	};
	assert.deepEqual(
		body.items.filter(({ deal_id }) => ours.has(deal_id)),
		[
			item(extracted, "Example signed lease.pdf", "produced", {
				executed_on: "2025-01-15",
				commencement_on: "2025-03-01",
				expiration_on: "2035-02-28",
			}),
			item(readOther, "Example other file.pdf", "produced", {
				executed_on: null,
				commencement_on: null,
				expiration_on: "2031-06-30",
			}),
			item(scanned, "Example lease file.pdf", "no_text"),
			item(unread, "Example amendment file.pdf", "pending"),
		],
	);
});
