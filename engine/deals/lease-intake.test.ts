import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { promisify } from "node:util";
import pg from "pg";
import { z } from "zod";
import fixture from "../../docs/deal-capture-plan-linking/replay-starting-state.json" with {
	type: "json",
};
import { readDocRecord } from "../doc-reads.ts";
import { nextTransaction } from "../next-connection.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { readNextBoard } from "./next-board.ts";
import { readNextDealDetail } from "./next-detail.ts";

const { db, setup, cleanup, save, readerUrl, writerUrl, connectionString } =
	doorTest();
const owner = randomUUID();
const other = randomUUID();
const tenant = randomUUID();
const property = randomUUID();
const suite = randomUUID();
const otherProperty = randomUUID();
const otherSuite = randomUUID();
const partner = { user: "joe" };
const job = { job: "mail_capture", for_user: "joe" };
const { lease_pages, draft_pages } = fixture;

before(async () => {
	await setup();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into role values ('client', 'Client');
		insert into how_found values ('referral', 'Referral');
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example Partner'),
			('${other}', 'person', 'Example Second Partner'),
			('${tenant}', 'company', 'Example Tenant');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'joe', true), ('${other}', 'dell', true);
		update party set how_found = 'referral' where id = '${tenant}';
		insert into party_role (party_id, role) values ('${tenant}', 'client');
		insert into property (id, address) values ('${property}', '100 Example Way'),
			('${otherProperty}', '200 Example Way');
		insert into suite (id, property_id, label) values
			('${suite}', '${property}', '210'), ('${otherSuite}', '${otherProperty}', '210');
		insert into document_kind values ('lease', 'Lease');
		commit;`);
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});

async function dealWithFile(content_type = "application/pdf") {
	const deal = randomUUID();
	const document = randomUUID();
	const activity = randomUUID();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example ${deal}', '${owner}');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${tenant}', 'client');
		insert into deal_property (deal_id, property_id) values ('${deal}', '${property}');
		insert into document (id, deal_id, name, r2_key, content_type, sha256, bytes, kind)
			values ('${document}', '${deal}', 'Example signed lease.pdf', 'example/${document}',
				'${content_type}', repeat('a', 64), 42, 'lease');
		insert into activity (id, kind, happened_at) values ('${activity}', 'email', now());
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${activity}', '${activity}@example.test', 'sender@example.test', 'Example', 'Example body');
		insert into activity_about (activity_id, deal_id) values ('${activity}', '${deal}');
		insert into email_mailbox (activity_id, user_id) values ('${activity}', '${owner}');
		insert into email_document (email_activity_id, document_id) values ('${activity}', '${document}');
		commit;`);
	return { deal, document, path: `deals/${deal}/documents/${document}` };
}

const extraction = {
	method: "pdf_text",
	extractor_version: "pdf-v1",
	model: null,
	text_format_version: "pages-v1",
};
const pdf = (pages = lease_pages, extra = {}) => ({
	idempotency_key: randomUUID(),
	...extraction,
	pages,
	...extra,
});
const structured = (extra = {}) => ({
	idempotency_key: randomUUID(),
	...extraction,
	method: "structured_extraction",
	extractor_version: "structured-v1",
	model: "example-model",
	readings: [],
	...extra,
});
const extract = (path: string, args: object, caller = job) =>
	save(caller, `${path}/extractions`, args);
const read = (path: string) =>
	save(partner, `${path}/lease-candidate`, {}, "GET");

async function refusal(
	result: ReturnType<typeof save>,
	status: number,
	error: string,
	extra = {},
) {
	const [actual, body] = await result;
	assert.equal(actual, status, JSON.stringify(body));
	assert.partialDeepStrictEqual(body, { error, ...extra });
}

test("only the job's mailbox gets an extraction receipt and each PDF cache key saves once", async () => {
	const { deal, document, path } = await dealWithFile();
	await refusal(read(path), 404, "not_found");
	await refusal(
		extract(path, pdf(), { ...job, for_user: "dell" }),
		404,
		"not_found",
	);
	await refusal(
		extract(path, pdf(), { ...job, job: "old_system" }),
		403,
		"unknown_job",
	);
	await refusal(
		extract(path, pdf(), { ...job, for_user: "" }),
		404,
		"not_found",
	);
	await refusal(
		extract(`deals/${randomUUID()}/documents/${document}`, pdf()),
		404,
		"not_found",
	);
	await refusal(
		extract(path, pdf([], { model: "example-model" })),
		422,
		"invalid_field_value",
	);
	await refusal(extract(path, structured()), 409, "pdf_text_missing");

	const body = pdf();
	const [first, retry] = await Promise.all([
		extract(path, body),
		extract(path, pdf()),
	]);
	assert.equal(first[0], 201, JSON.stringify(first[1]));
	assert.equal(retry[0], 201, JSON.stringify(retry[1]));
	assert.equal(first[1].extraction_id, retry[1].extraction_id);
	assert.deepEqual([first[1].existing, retry[1].existing].sort(), [
		false,
		true,
	]);
	assert.deepEqual(first[1].candidate, {
		document_type: "lease",
		executed: true,
		savable: true,
		problems: [],
	});
	assert.deepEqual(await extract(path, body), [
		201,
		{ ...first[1], existing: true },
	]);
	await refusal(
		extract(path, structured({ text_format_version: "other-pages" })),
		409,
		"pdf_text_missing",
	);
	const [status, candidate] = await read(path);
	assert.equal(status, 200, JSON.stringify(candidate));
	assert.partialDeepStrictEqual(candidate, {
		document_id: document,
		candidate: { document_type: "lease", executed: true, savable: true },
		target: { status: "resolved", property_id: property, suite_ids: [suite] },
	});
	assert.deepEqual(
		(
			await db.query(
				"select status, pages, model from document_extraction where deal_id = $1 and method = 'pdf_text'",
				[deal],
			)
		).rows,
		[{ status: "produced", pages: lease_pages, model: null }],
	);
});

test("one structured attempt augments its PDF and concurrent distinct cache keys cannot both save", async () => {
	const { document, path } = await dealWithFile();
	const onlyMissingExpiration = lease_pages.map((text) =>
		text.replace("Expiration Date:", "Lease End:"),
	);
	assert.equal((await extract(path, pdf(onlyMissingExpiration)))[0], 201);
	const readings = [
		{
			field: "expiration_on",
			value: "2036-12-31",
			page: 1,
			start: 46,
			end: 63,
			method: "structured_extraction",
			confidence: 0.9,
		},
	];
	const results = await Promise.all([
		extract(path, structured({ readings })),
		extract(path, structured({ readings, model: "example-second-model" })),
	]);
	const accepted = results.find(([status]) => status === 201);
	const refused = results.find(([status]) => status === 409);
	assert.ok(accepted, JSON.stringify(results));
	assert.equal(refused?.[1].error, "extraction_attempted");
	const recorded = await db.query(
		"select method, status, pages, receipt, model from document_extraction where document_id = $1 order by method",
		[document],
	);
	assert.deepEqual(
		recorded.rows.map(({ method, status }) => [method, status]),
		[
			["pdf_text", "produced"],
			["structured_extraction", "receipt_only"],
		],
	);
	const row = recorded.rows[1];
	assert.deepEqual(row.pages, []);
	assert.deepEqual(row.receipt, { readings });
	const [status, cached] = await extract(
		path,
		structured({ readings, model: row.model }),
	);
	assert.equal(status, 201);
	assert.deepEqual(cached, { ...accepted[1], existing: true });
	assert.equal(
		(
			await extract(
				path,
				pdf(["\u0085\u001c"], { extractor_version: "pdf-v2" }),
			)
		)[0],
		201,
	);
	assert.equal(
		(
			await db.query(
				"select status from document_extraction where document_id = $1 and extractor_version = 'pdf-v2'",
				[document],
			)
		).rows[0]?.status,
		"no_text",
	);
	const [readStatus, response] = await read(path);
	assert.equal(readStatus, 200, JSON.stringify(response));
	assert.partialDeepStrictEqual(response, {
		coverage: "no_text",
		candidate: {
			executed: false,
			savable: false,
			terms: { expiration_on: { status: "missing" } },
		},
	});
});

function terms() {
	return {
		executed_on: "2026-10-15",
		commencement_on: "2027-01-01",
		expiration_on: "2036-12-31",
		rent_starts_on: "2027-02-01",
		rent_days_after_delivery: null,
		term_months: 120,
		rent_per_sf_yr: "32.75",
		nnn_per_sf_yr: "4.50",
	};
}

const saveBody = (document_id: string, extra = {}) => ({
	idempotency_key: randomUUID(),
	base_version: null,
	document_id,
	property_id: property,
	suite_ids: [suite],
	terms: terms(),
	options: [
		{
			number: 1,
			kind: "renewal",
			notice_on: "2036-09-30",
			terms: "Example option",
		},
	],
	...extra,
});

test("cited lease language and credentialed signers survive replay and save", async () => {
	const { deal, document, path } = await dealWithFile();
	const page = [
		"LEASE",
		"Lease Date: October 15, 2026",
		"Commencement Date: 2027-01-01",
		"Expiration Date: 2036-12-31",
		"The initial term is ten (10) years.",
		"Rent is $32.50 per rentable square foot per annum.",
		"LANDLORD: Example Owner",
		"By: Jane Roe, Manager",
		"TENANT: Example Tenant",
		"By: /s/ Jane Doe, DDS",
	].join("\n");
	assert.equal((await extract(path, pdf([page])))[0], 201);
	const readings = [
		["executed_on", "2026-10-15", "October 15, 2026"],
		["term_months", "120", "ten (10) years"],
		["rent_per_sf_yr", "32.50", "$32.50"],
		["signature", "tenant", "By: /s/ Jane Doe, DDS"],
	].map(([field, value, quote = ""]) => {
		const start = page.indexOf(quote);
		return {
			field,
			value,
			page: 0,
			start,
			end: start + quote.length,
			method: "structured_extraction",
		};
	});
	const [status, receipt] = await extract(path, structured({ readings }));
	assert.equal(status, 201);
	assert.partialDeepStrictEqual(receipt.candidate, {
		executed: true,
		savable: true,
	});
	assert.partialDeepStrictEqual((await read(path))[1].candidate, {
		savable: true,
		terms: {
			executed_on: { value: "2026-10-15" },
			term_months: { value: "120" },
			rent_per_sf_yr: { value: "32.50" },
		},
	});
	await offerFor(deal, 1);
	const body = saveBody(document, {
		terms: { ...terms(), rent_per_sf_yr: "32.50" },
	});
	assert.equal((await save(partner, `deals/${deal}/leases`, body))[0], 201);
});

test("placeholder signatures cannot authorize a lease through extraction, replay or save", async () => {
	const { deal, document, path } = await dealWithFile();
	const page = [
		"LEASE",
		"Effective Date: 2026-10-15",
		"Commencement Date: 2027-01-01",
		"Expiration Date: 2036-12-31",
		"Base rent: $3200 per month",
		"LANDLORD: Example Owner",
		"By: TBD",
		"TENANT: Example Tenant",
		"By: TBD",
	].join("\n");
	const body = pdf([page]);
	const [status, result] = await extract(path, body);
	assert.equal(status, 201);
	assert.partialDeepStrictEqual(result.candidate, {
		executed: false,
		savable: false,
	});
	const claim = { page: 0, start: 0, end: 5, method: "structured_extraction" };
	const readings = [
		{ ...claim, field: "term_months", value: "999" },
		{
			...claim,
			field: "executed_on",
			value: "2026-10-15",
			start: page.indexOf("2026"),
			end: page.indexOf("2026") + 10,
		},
		...["landlord", "tenant"].map((value) => ({
			...claim,
			field: "signature",
			value,
			start: page.indexOf(value.toUpperCase()),
			end: page.indexOf("TBD", page.indexOf(value.toUpperCase())) + 3,
		})),
	];
	const [attempt, receipt] = await extract(path, structured({ readings }));
	assert.equal(attempt, 201);
	assert.partialDeepStrictEqual(receipt.candidate, {
		executed: false,
		savable: false,
	});
	assert.deepEqual((await extract(path, body))[1].candidate, receipt.candidate);
	const [, response] = await read(path);
	assert.partialDeepStrictEqual(response, {
		candidate: {
			executed: false,
			savable: false,
			terms: {
				executed_on: { status: "missing" },
				term_months: { status: "missing" },
				rent_per_sf_yr: { status: "missing" },
			},
		},
	});
	await refusal(
		save(partner, `deals/${deal}/leases`, saveBody(document)),
		422,
		"document_not_executed",
	);
});

async function offerFor(
	deal: string,
	round: number,
	acceptedProperty = property,
	rent: number | null = null,
) {
	const id = randomUUID();
	await db.query(`begin;
		set local engine.job = 'old_system';
		update offer set status = 'superseded' where deal_id = '${deal}' and status = 'accepted';
		insert into offer (id, deal_id, property_id, round, from_party_id, from_role, offered_at, status, rent_per_sf_yr)
		values ('${id}', '${deal}', '${acceptedProperty}', ${round}, '${tenant}', 'client', now(), 'accepted', ${rent});
		commit;`);
	return id;
}

test("a partner saves each lease version and its dates in one transaction", async () => {
	const { deal, document, path } = await dealWithFile();
	const endpoint = `deals/${deal}/leases`;
	const firstOffer = await offerFor(deal, 1);
	assert.equal((await extract(path, pdf()))[0], 201);
	const body = saveBody(document);
	const proposed = [
		{ kind: "lease_commencement", due_on: "2027-01-01" },
		{ kind: "rent_start", due_on: "2027-02-01" },
		{ kind: "option_notice", due_on: "2036-09-30" },
		{ kind: "lease_end", due_on: "2036-12-31" },
	];
	const [status, lease] = await save(partner, endpoint, body);
	assert.equal(status, 201, JSON.stringify(lease));
	assert.deepEqual(lease, {
		ok: true,
		lease_id: lease.lease_id,
		lease_version_id: lease.lease_version_id,
		version: 1,
		proposed,
	});
	assert.deepEqual(await save(partner, endpoint, body), [201, lease]);
	await refusal(
		save(partner, endpoint, saveBody(document)),
		409,
		"version_conflict",
		{ current_version: 1 },
	);
	assert.deepEqual(
		(
			await db.query(
				`select l.party_id, l.property_id, v.id, v.version, v.document_id, v.offer_id, v.rent_per_sf_yr::text,
		(select array_agg(suite_id) from lease_suite where lease_version_id = v.id) as suites,
		(select jsonb_agg(jsonb_build_object('number', number, 'kind', kind, 'notice_on', notice_on, 'terms', terms))
			from lease_option where lease_version_id = v.id) as options
		from lease l join lease_version v on v.lease_id = l.id where l.deal_id = $1`,
				[deal],
			)
		).rows,
		[
			{
				party_id: tenant,
				property_id: property,
				id: lease.lease_version_id,
				version: 1,
				document_id: document,
				offer_id: firstOffer,
				rent_per_sf_yr: "32.75",
				suites: [suite],
				options: body.options,
			},
		],
	);
	const doc = await nextTransaction(readerUrl, "read", (tx) =>
		readDocRecord(
			tx,
			{
				ref: { kind: "deal", id: deal },
				label: "Example Deal",
				href: `/deals?deal=${deal}`,
			},
			partner.user,
		),
	);
	assert.ok(doc && "critical_dates" in doc);
	assert.partialDeepStrictEqual(
		doc.critical_dates?.find(({ kind }) => kind === "lease_commencement"),
		{
			kind: "lease_commencement",
			due_on: "2027-01-01",
			status: "proposed",
			document: { id: document, name: "Example signed lease.pdf" },
		},
	);

	await db.query(`begin; select set_config('engine.user_id', '${owner}', true);
		update critical_date set status = 'open'
		where lease_version_id = '${lease.lease_version_id}' and kind = 'lease_commencement';
		insert into deal_property (deal_id, property_id) values ('${deal}', '${otherProperty}');
		commit;`);
	await offerFor(deal, 2, otherProperty);
	const amendments = await Promise.all([
		save(
			partner,
			endpoint,
			saveBody(document, {
				base_version: 1,
				terms: { ...terms(), expiration_on: "2037-01-02" },
			}),
		),
		save(
			partner,
			endpoint,
			saveBody(document, {
				base_version: 1,
				terms: { ...terms(), expiration_on: "2037-01-03" },
			}),
		),
	]);
	assert.deepEqual(
		amendments.map(([status]) => status).sort(),
		[201, 409],
		JSON.stringify(amendments),
	);
	const next = amendments.find(([status]) => status === 201)?.[1];
	assert.equal(next?.version, 2);
	assert.equal(next?.lease_id, lease.lease_id);
	assert.equal(
		amendments.find(([status]) => status === 409)?.[1].current_version,
		2,
	);
	assert.deepEqual(
		(
			await db.query(
				"select version, offer_id from lease_version where lease_id = $1 order by version",
				[lease.lease_id],
			)
		).rows,
		[
			{ version: 1, offer_id: firstOffer },
			{ version: 2, offer_id: null },
		],
	);
	assert.deepEqual(
		(
			await db.query(
				"select status from critical_date where deal_id = $1 and lease_version_id is not null and kind = 'lease_commencement' order by status",
				[deal],
			)
		).rows,
		[{ status: "open" }, { status: "proposed" }],
	);
});

test("a refused lease save leaves no partial records", async () => {
	const unsigned = await dealWithFile();
	const loi = await dealWithFile();
	const signed = await dealWithFile();
	assert.equal((await extract(unsigned.path, pdf(draft_pages)))[0], 201);
	assert.equal(
		(
			await extract(
				loi.path,
				pdf(["LETTER OF INTENT", ...lease_pages.slice(1)]),
			)
		)[0],
		201,
	);
	const endpoint = `deals/${signed.deal}/leases`;
	await refusal(
		save(partner, endpoint, saveBody(signed.document)),
		422,
		"document_not_lease",
	);
	assert.equal((await extract(signed.path, pdf()))[0], 201);
	const dateHistory = () =>
		rows(
			"select * from critical_date where deal_id = any($1::uuid[]) order by id",
			[[unsigned.deal, loi.deal, signed.deal]],
		);
	const beforeRefusals = await dateHistory();
	assert.ok(
		beforeRefusals.every(
			(date) =>
				date.document_id === signed.document ||
				date.document_id === loi.document,
		),
	);
	await refusal(
		save(job, endpoint, saveBody(signed.document)),
		403,
		"unknown_job",
	);
	await refusal(
		save(partner, `deals/${randomUUID()}/leases`, saveBody(signed.document)),
		404,
		"deal_not_found",
	);
	await refusal(
		save(partner, `deals/${unsigned.deal}/leases`, saveBody(unsigned.document)),
		422,
		"document_not_executed",
	);
	await refusal(
		save(partner, `deals/${loi.deal}/leases`, saveBody(loi.document)),
		422,
		"document_not_lease",
	);
	await refusal(
		save(partner, endpoint, saveBody(unsigned.document)),
		404,
		"not_found",
	);
	await refusal(
		save(
			partner,
			endpoint,
			saveBody(signed.document, { property_id: otherProperty }),
		),
		422,
		"property_unresolved",
		{ choices: [property] },
	);
	await refusal(
		save(
			partner,
			endpoint,
			saveBody(signed.document, { suite_ids: [otherSuite] }),
		),
		422,
		"property_unresolved",
		{ choices: [property] },
	);
	await refusal(
		save(
			partner,
			endpoint,
			saveBody(signed.document, {
				terms: { ...terms(), expiration_on: "bad" },
			}),
		),
		422,
		"invalid_field_value",
	);
	await refusal(
		save(
			partner,
			endpoint,
			saveBody(signed.document, {
				terms: { ...terms(), expiration_on: "2026-10-16" },
			}),
		),
		422,
		"database_refused_the_statement",
		{ rule: "lease_dates_in_order" },
	);
	await refusal(
		save(
			partner,
			endpoint,
			saveBody(signed.document, {
				options: [
					{
						number: 1,
						kind: "renewal",
						notice_on: "2037-01-01",
						terms: "Example option after expiration",
					},
				],
			}),
		),
		422,
		"database_refused_the_statement",
		{ rule: "lease_option_before_expiration" },
	);
	for (const { deal } of [unsigned, loi, signed]) {
		assert.equal(
			(await db.query("select from lease where deal_id = $1", [deal])).rowCount,
			0,
		);
	}
	assert.deepEqual(await dateHistory(), beforeRefusals);
});

const hash = "a".repeat(64);
const marked = (pages: string[], coverage: string, extra = {}) =>
	pdf(pages, { sha256: hash, coverage, ...extra });
const pinned = (source_id: string, extra = {}) =>
	structured({ source_id, sha256: hash, ...extra });
const quoted = (page: number, quote: string, pages = lease_pages) => {
	const start = pages[page]?.indexOf(quote) ?? -1;
	assert.ok(start >= 0, quote);
	return { page, start, end: start + quote.length };
};
const rows = async (query: string, values: unknown[] = []) =>
	(await db.query(query, values)).rows;
const accepted = async (result: ReturnType<typeof save>) => {
	const [status, body] = await result;
	assert.equal(status, 201, JSON.stringify(body));
	return body;
};
const candidateShape = z.looseObject({
	executed: z.boolean(),
	problems: z.array(z.string()),
	terms: z.record(z.string(), z.looseObject({ status: z.string() })),
	options: z.array(z.unknown()),
});
const extracted = async (result: ReturnType<typeof save>) =>
	z.looseObject({ extraction_id: z.string() }).parse(await accepted(result));
const review = (body: unknown) =>
	z
		.looseObject({
			candidate: candidateShape,
			observed: candidateShape.optional(),
		})
		.parse(body);

async function waitForLockWaits(count: number) {
	for (let attempt = 0; attempt < 2000; attempt++) {
		await db.query("select pg_stat_clear_snapshot()");
		const [{ n }] = await rows(
			"select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
		);
		if (n >= count) return;
	}
	assert.fail(`expected ${count} sessions waiting on locks`);
}

async function client() {
	const connection = new pg.Client({
		connectionString,
		options: "-c search_path=next -c TimeZone=UTC",
	});
	await connection.connect();
	return connection;
}

const successor = (deal: string, document: string, id = randomUUID()) => `
	set local engine.job = 'old_system';
	insert into document (id, deal_id, name, r2_key, content_type, sha256, bytes, kind, version, supersedes_id)
		values ('${id}', '${deal}', 'Example replacement lease.pdf', 'example/${id}', 'application/pdf',
			repeat('b', 64), 43, 'lease', 2, '${document}');`;

test("a savable PDF still takes one bound model receipt whose conflicting citation stays beside the text's", async () => {
	const { document, path } = await dealWithFile();
	const text = await extracted(extract(path, marked(lease_pages, "complete")));
	assert.partialDeepStrictEqual(text, {
		existing: false,
		coverage: "complete",
		structured_allowed: true,
		candidate: { executed: true, savable: true, problems: [] },
	});
	const readings = [
		{
			field: "rent_per_sf_yr",
			value: "34.00",
			...quoted(3, "Base annual rent: $34.00/SF/yr"),
			method: "structured_extraction",
			confidence: 1,
		},
		{
			field: "document_type",
			value: "loi",
			...quoted(0, "LEASE AGREEMENT"),
			method: "structured_extraction",
		},
	];
	const body = pinned(text.extraction_id, { readings });
	const model = await extracted(extract(path, body));
	assert.partialDeepStrictEqual(model, {
		existing: false,
		coverage: "complete",
		structured_allowed: false,
		candidate: {
			document_type: "lease",
			executed: true,
			savable: false,
			problems: ["document_type_invalid", "rent_per_sf_yr_contradictory"],
		},
	});
	assert.deepEqual(await extract(path, body), [
		201,
		{ ...model, existing: true },
	]);
	assert.deepEqual(
		await rows(
			`select e.method, e.status, e.receipt, p.source_id, p.coverage
			from document_extraction e join document_extraction_projection p on p.extraction_id = e.id
			where e.document_id = $1 order by e.method`,
			[document],
		),
		[
			{
				method: "pdf_text",
				status: "produced",
				receipt: null,
				source_id: null,
				coverage: "complete",
			},
			{
				method: "structured_extraction",
				status: "receipt_only",
				receipt: { readings },
				source_id: text.extraction_id,
				coverage: null,
			},
		],
	);
	assert.partialDeepStrictEqual((await read(path))[1], {
		extraction_id: text.extraction_id,
		coverage: "complete",
		candidate: {
			document_type: "lease",
			terms: {
				rent_per_sf_yr: {
					status: "contradictory",
					values: [
						{
							value: "32.50",
							citations: [{ page: 1, start: 81, end: 112, method: "pdf_text" }],
						},
						{
							value: "34.00",
							citations: [
								{ page: 3, start: 0, end: 30, method: "structured_extraction" },
							],
						},
					],
				},
			},
		},
	});
});

test("a newer same-format PDF alone supplies terms and neither inherits nor resets the model budget", async () => {
	const shifted = lease_pages.map(
		(page) => `Example cover line\n${page.replace("2036", "2037")}`,
	);
	const stored = await dealWithFile();
	const a = await extracted(
		extract(stored.path, marked(lease_pages, "complete")),
	);
	const late = pinned(a.extraction_id);
	const receipt = await extracted(extract(stored.path, late));
	const b = await extracted(
		extract(
			stored.path,
			marked(shifted, "complete", { extractor_version: "pdf-v2" }),
		),
	);
	assert.equal(b.structured_allowed, false);
	const [, response] = await read(stored.path);
	assert.partialDeepStrictEqual(response, {
		extraction_id: b.extraction_id,
		candidate: {
			executed: true,
			terms: {
				executed_on: {
					status: "found",
					citations: [{ page: 0, start: 153, end: 169, method: "pdf_text" }],
				},
				expiration_on: {
					status: "found",
					value: "2037-12-31",
					citations: [{ page: 1, start: 71, end: 88, method: "pdf_text" }],
				},
			},
		},
	});
	assert.ok(
		!JSON.stringify(response).includes("structured_extraction"),
		"the earlier file's receipt stays with it",
	);
	await refusal(
		extract(
			stored.path,
			pinned(b.extraction_id, { model: "example-second-model" }),
		),
		409,
		"extraction_attempted",
	);
	await refusal(extract(stored.path, late), 409, "target_changed");
	await refusal(
		extract(
			stored.path,
			pinned(a.extraction_id, { model: "example-third-model" }),
		),
		409,
		"target_changed",
	);
	assert.deepEqual(
		await rows(
			`select e.id, p.source_id from document_extraction e
			join document_extraction_projection p on p.extraction_id = e.id
			where e.document_id = $1 order by e.extracted_at`,
			[stored.document],
		),
		[
			{ id: a.extraction_id, source_id: null },
			{ id: receipt.extraction_id, source_id: a.extraction_id },
			{ id: b.extraction_id, source_id: null },
		],
	);

	const delayed = await dealWithFile();
	const first = await extracted(
		extract(delayed.path, marked(lease_pages, "complete")),
	);
	const second = await extracted(
		extract(
			delayed.path,
			marked(shifted, "complete", { extractor_version: "pdf-v2" }),
		),
	);
	assert.equal(second.structured_allowed, true);
	await refusal(
		extract(delayed.path, pinned(first.extraction_id)),
		409,
		"target_changed",
	);
	await extracted(extract(delayed.path, pinned(second.extraction_id)));
	await refusal(
		extract(delayed.path, pinned(first.extraction_id)),
		409,
		"target_changed",
	);
});

test("new textless, unavailable and partial attempts cannot authorize a save while old text and comments stay readable", async () => {
	const { deal, document, path } = await dealWithFile();
	const original = await extracted(
		extract(path, marked(lease_pages, "complete")),
	);
	const commentQuote = "Base Rent: $32.50 per square foot per year";
	const location = quoted(1, commentQuote);
	const [commented, comment] = await save(partner, `${path}/comments`, {
		idempotency_key: randomUUID(),
		content_hash: hash,
		extraction_id: original.extraction_id,
		page: 2,
		start: location.start,
		end: location.end,
		quote: commentQuote,
		comment: "Example rent note.",
	});
	assert.equal(commented, 201, JSON.stringify(comment));
	await refusal(
		extract(path, marked(["", " "], "partial", { extractor_version: "pdf-x" })),
		422,
		"invalid_field_value",
		{ fields: ["coverage"] },
	);
	await refusal(
		extract(path, pdf(lease_pages, { coverage: "complete" })),
		422,
		"invalid_field_value",
		{ fields: ["sha256"] },
	);
	await refusal(
		extract(
			path,
			marked(lease_pages, "complete", {
				sha256: "c".repeat(64),
				extractor_version: "pdf-x",
			}),
		),
		422,
		"sha256_mismatch",
	);
	const attempts = [
		["no_text", ["", "\u0085"], "document_not_lease"],
		["unavailable", [], "document_not_lease"],
		["partial", [...lease_pages, ""], "document_not_executed"],
	] as const;
	for (const [coverage, pages, error] of attempts) {
		const attempt = await extracted(
			extract(
				path,
				marked([...pages], coverage, { extractor_version: `pdf-${coverage}` }),
			),
		);
		assert.partialDeepStrictEqual(attempt, {
			coverage,
			structured_allowed: false,
			candidate: { executed: false, savable: false },
		});
		const response = review((await read(path))[1]);
		assert.partialDeepStrictEqual(response, {
			extraction_id: attempt.extraction_id,
			coverage,
			candidate: { executed: false, savable: false },
		});
		assert.ok(response.candidate.problems.includes(`extraction_${coverage}`));
		assert.equal(
			response.candidate.terms.commencement_on?.status,
			coverage === "partial" ? "found" : "missing",
		);
		await refusal(
			save(partner, `deals/${deal}/leases`, saveBody(document)),
			422,
			error,
		);
		await refusal(
			extract(path, pinned(attempt.extraction_id)),
			409,
			"pdf_text_missing",
		);
	}
	const [, comments] = await save(partner, `${path}/comments`, {}, "GET");
	assert.ok(JSON.stringify(comments).includes("Example rent note."));
	const [textStatus, text] = await save(
		partner,
		`${path}/text?extraction_id=${original.extraction_id}`,
		{},
		"GET",
	);
	assert.equal(textStatus, 200, JSON.stringify(text));
	assert.ok(JSON.stringify(text).includes("Base Rent: $32.50"));
	assert.equal(
		(await rows("select from lease where deal_id = $1", [deal])).length,
		0,
	);
});

test("a replaced file refuses new writes, replays and saves in either lock order", async () => {
	const { deal, document, path } = await dealWithFile();
	const text = marked(lease_pages, "complete");
	await extracted(extract(path, text));
	const replacement = randomUUID();
	await db.query(`begin; ${successor(deal, document, replacement)} commit;`);
	const before = await rows(
		"select id from document_extraction where document_id = $1",
		[document],
	);
	await refusal(extract(path, text), 404, "not_found");
	await refusal(
		extract(path, marked(lease_pages, "complete", { extractor_version: "v9" })),
		404,
		"not_found",
	);
	await refusal(read(path), 404, "not_found");
	await refusal(
		save(partner, `deals/${deal}/leases`, saveBody(document)),
		404,
		"not_found",
	);
	assert.deepEqual(
		await rows("select id from document_extraction where document_id = $1", [
			document,
		]),
		before,
	);
	await refusal(
		read(`deals/${deal}/documents/${replacement}`),
		404,
		"not_found",
	);
	await refusal(
		save(partner, `deals/${deal}/leases`, saveBody(replacement)),
		422,
		"document_not_lease",
	);

	const raced = await dealWithFile();
	await extracted(extract(raced.path, marked(lease_pages, "complete")));
	await db.query(`begin; ${successor(raced.deal, raced.document)}`);
	const blocked = save(
		partner,
		`deals/${raced.deal}/leases`,
		saveBody(raced.document),
	);
	await waitForLockWaits(1);
	await db.query("commit");
	await refusal(blocked, 404, "not_found");
	assert.equal(
		(await rows("select from lease where deal_id = $1", [raced.deal])).length,
		0,
	);

	const first = await dealWithFile();
	const late = marked(lease_pages, "complete");
	const replacing = await client();
	try {
		await db.query("begin; lock table document_extraction in share mode");
		const written = extract(first.path, late);
		await waitForLockWaits(1);
		const replaced = replacing.query(
			`begin; ${successor(first.deal, first.document)} commit;`,
		);
		await waitForLockWaits(2);
		await db.query("rollback");
		await accepted(written);
		await replaced;
	} finally {
		await replacing.end();
	}
	await refusal(extract(first.path, late), 404, "not_found");
	await refusal(read(first.path), 404, "not_found");
});

test("a partner's corrected lease reopens over new evidence, and a late model receipt never adds a version", async () => {
	const optionPages = [
		lease_pages[0] ?? "",
		`${lease_pages[1]}\nRent Commencement Date: February 1, 2027`,
		lease_pages[2] ?? "",
		[
			"Option 1 Kind: renewal",
			"Option 1 Notice Date: 2036-09-30",
			"Option 1 Terms: Example option",
			"Option 2 Kind: expansion",
			"Option 2 Notice Date: 2030-01-01",
			"Option 2 Terms: Example expansion",
		].join("\n"),
	];
	const corrected = (document: string, extraction_id: string, extra = {}) =>
		saveBody(document, {
			extraction_id,
			suite_ids: [],
			terms: {
				...terms(),
				rent_starts_on: null,
				term_months: null,
				nnn_per_sf_yr: null,
			},
			...extra,
		});
	for (const modelFirst of [true, false]) {
		const { deal, document, path } = await dealWithFile();
		const text = await extracted(
			extract(path, marked(optionPages, "complete")),
		);
		const [, opened] = await read(path);
		assert.partialDeepStrictEqual(opened, {
			base_version: null,
			extraction_id: text.extraction_id,
			target: { status: "resolved", suite_ids: [suite] },
		});
		assert.equal(opened.observed, undefined);
		const model = () => extracted(extract(path, pinned(text.extraction_id)));
		const edit = () =>
			accepted(
				save(
					partner,
					`deals/${deal}/leases`,
					corrected(document, text.extraction_id),
				),
			);
		if (modelFirst) await model();
		const saved = await edit();
		if (!modelFirst) await model();
		assert.equal(saved.version, 1);
		assert.deepEqual(
			await rows(
				"select v.version, d.kind from lease_version v join lease l on l.id = v.lease_id left join critical_date d on d.lease_version_id = v.id where l.deal_id = $1 order by d.kind",
				[deal],
			),
			[
				{ version: 1, kind: "lease_commencement" },
				{ version: 1, kind: "lease_end" },
				{ version: 1, kind: "option_notice" },
			],
		);
		const again = await extracted(
			extract(
				path,
				marked(optionPages, "complete", { extractor_version: "pdf-v2" }),
			),
		);
		const reopened = review((await read(path))[1]);
		const pdfCitation = (page: number, quote: string) => [
			{ ...quoted(page, quote, optionPages), method: "pdf_text" },
		];
		assert.partialDeepStrictEqual(reopened, {
			base_version: 1,
			extraction_id: again.extraction_id,
			coverage: "complete",
			target: { status: "resolved", property_id: property, suite_ids: [] },
			candidate: {
				executed: true,
				terms: {
					executed_on: {
						status: "found",
						value: "2026-10-15",
						citations: pdfCitation(0, "October 15, 2026"),
					},
					rent_per_sf_yr: { status: "found", value: "32.75", citations: [] },
					rent_starts_on: { status: "missing" },
					term_months: { status: "missing" },
				},
				options: [
					{
						number: 1,
						kind: { status: "found", value: "renewal" },
						terms: { status: "found", value: "Example option" },
					},
				],
			},
			observed: {
				terms: {
					rent_per_sf_yr: {
						status: "found",
						value: "32.50",
						citations: pdfCitation(1, "$32.50 per square foot per year"),
					},
					rent_starts_on: { status: "found", value: "2027-02-01" },
				},
			},
		});
		assert.equal(reopened.candidate.options.length, 1);
		assert.equal(reopened.observed?.options.length, 2);
		await refusal(
			save(
				partner,
				`deals/${deal}/leases`,
				corrected(document, text.extraction_id, { base_version: 1 }),
			),
			409,
			"target_changed",
		);
		assert.equal(
			(
				await rows(
					"select from lease_version v join lease l on l.id = v.lease_id where l.deal_id = $1",
					[deal],
				)
			).length,
			1,
		);
	}
});

test("a saved suite stays the selection while the current file names another suite or none", async () => {
	for (const suiteLine of ["Suite: 220", ""]) {
		const { deal, document, path } = await dealWithFile();
		const first = await extracted(
			extract(path, marked(lease_pages, "complete")),
		);
		await accepted(
			save(
				partner,
				`deals/${deal}/leases`,
				saveBody(document, { extraction_id: first.extraction_id }),
			),
		);
		const pages = lease_pages.map((page) =>
			page.replace("Suite: 210", suiteLine),
		);
		await extracted(
			extract(path, marked(pages, "complete", { extractor_version: "pdf-v2" })),
		);
		const reopened = review((await read(path))[1]);
		assert.partialDeepStrictEqual(reopened, {
			target: { status: "resolved", property_id: property, suite_ids: [suite] },
			candidate: {
				terms: {
					suite_label: { status: "found", value: "210", citations: [] },
				},
			},
			observed: {
				terms: {
					suite_label: suiteLine
						? { status: "found", value: "220" }
						: { status: "missing" },
				},
			},
		});
	}
});

test("one PDF and one structured receipt land per key and format, and a failed projection leaves neither half", async () => {
	const { document, path } = await dealWithFile();
	const body = marked(lease_pages, "complete");
	const texts = await Promise.all([
		extract(path, body),
		extract(path, { ...body, idempotency_key: randomUUID() }),
	]);
	assert.deepEqual(
		texts.map(([status, answer]) => [status, answer.existing]).sort(),
		[
			[201, false],
			[201, true],
		],
	);
	const source = z.string().parse(texts[0][1].extraction_id);
	assert.equal(texts[1][1].extraction_id, source);
	await refusal(
		extract(path, { ...body, pages: [...lease_pages, "Example change"] }),
		409,
		"key_reuse",
	);
	await refusal(
		extract(path, {
			...body,
			idempotency_key: randomUUID(),
			pages: [...lease_pages, "Example change"],
			coverage: "complete",
		}),
		409,
		"target_changed",
	);
	const models = await Promise.all([
		extract(path, pinned(source)),
		extract(path, pinned(source, { model: "example-second-model" })),
	]);
	const winner = models.find(([status]) => status === 201)?.[1];
	assert.ok(winner, JSON.stringify(models));
	assert.equal(
		models.find(([status]) => status === 409)?.[1].error,
		"extraction_attempted",
	);
	assert.deepEqual(
		await rows(
			`select e.method, count(p.extraction_id)::int as projected from document_extraction e
			left join document_extraction_projection p on p.extraction_id = e.id
			where e.document_id = $1 group by e.method order by e.method`,
			[document],
		),
		[
			{ method: "pdf_text", projected: 1 },
			{ method: "structured_extraction", projected: 1 },
		],
	);
	const [, replay] = await extract(path, body);
	assert.deepEqual(replay, {
		extraction_id: source,
		existing: true,
		coverage: "complete",
		structured_allowed: false,
		candidate: winner.candidate,
	});

	const failed = await dealWithFile();
	await db.query(
		"alter table document_extraction_projection add constraint example_refusal check (false) not valid",
	);
	try {
		const [status] = await extract(
			failed.path,
			marked(lease_pages, "complete"),
		);
		assert.notEqual(status, 201);
	} finally {
		await db.query(
			"alter table document_extraction_projection drop constraint example_refusal",
		);
	}
	assert.deepEqual(
		await rows("select id from document_extraction where document_id = $1", [
			failed.document,
		]),
		[],
	);
});

test("old rows read neutral, old workers keep working, and reads use the projection rather than raw text", async () => {
	const legacy = await dealWithFile();
	const imported = randomUUID();
	await db.query("begin; set local engine.job = 'old_system'");
	await db.query(
		`insert into document_extraction (id, deal_id, document_id, extracted_at, method, extractor_version,
			model, text_format_version, status, pages, receipt, changed_at)
		values ($1, $2, $3, now() - interval '1 day', 'pdf_text', 'pdf-v0', null, 'pages-v1', 'produced', $4, null, now()),
			(gen_random_uuid(), $2, $3, now(), 'structured_extraction', 'structured-v0', 'example-model', 'pages-v1',
			'receipt_only', '{}', '{"readings": []}', now())`,
		[imported, legacy.deal, legacy.document, lease_pages],
	);
	await db.query("commit");
	const [status, neutral] = await read(legacy.path);
	assert.equal(status, 200, JSON.stringify(neutral));
	assert.partialDeepStrictEqual(neutral, {
		extraction_id: imported,
		coverage: "unknown",
		base_version: null,
		target: { status: "property_unresolved", choices: [property] },
		candidate: {
			document_type: "other",
			executed: false,
			savable: false,
			options: [],
			terms: { executed_on: { status: "missing" } },
		},
	});
	await refusal(
		extract(legacy.path, structured({ text_format_version: "pages-v1" })),
		409,
		"pdf_text_missing",
	);
	assert.deepEqual(
		await rows(
			"select p.* from document_extraction_projection p join document_extraction e on e.id = p.extraction_id where e.document_id = $1",
			[legacy.document],
		),
		[],
	);

	const old = await dealWithFile();
	const oldText = await extracted(extract(old.path, pdf()));
	assert.partialDeepStrictEqual(oldText, {
		coverage: "unknown",
		structured_allowed: false,
		candidate: { executed: true, savable: true },
	});
	const oldModel = structured();
	await extracted(extract(old.path, oldModel));
	await extracted(
		extract(old.path, pdf(lease_pages, { extractor_version: "pdf-v2" })),
	);
	await refusal(
		extract(old.path, structured({ model: "example-second-model" })),
		409,
		"pdf_text_missing",
	);
	await refusal(extract(old.path, oldModel), 409, "pdf_text_missing");

	const synthetic = await dealWithFile();
	const text = await extracted(
		extract(synthetic.path, marked(lease_pages, "complete")),
	);
	const replayed = marked(lease_pages, "complete");
	await extracted(extract(synthetic.path, replayed));
	await db.query(
		`update document_extraction_projection set grounded = '{"v": 1, "readings": [], "problems": ["example_problem"]}'
		where extraction_id = $1`,
		[text.extraction_id],
	);
	const projectedRead = review((await read(synthetic.path))[1]).candidate;
	assert.partialDeepStrictEqual(projectedRead, {
		document_type: "other",
		executed: false,
	});
	assert.ok(projectedRead.problems.includes("example_problem"));
	const projectedReplay = z
		.looseObject({ existing: z.boolean(), candidate: candidateShape.partial() })
		.parse((await extract(synthetic.path, replayed))[1]);
	assert.equal(projectedReplay.existing, true);
	assert.equal(projectedReplay.candidate.executed, false);
	assert.ok(projectedReplay.candidate.problems?.includes("example_problem"));
	await refusal(
		save(
			partner,
			`deals/${synthetic.deal}/leases`,
			saveBody(synthetic.document),
		),
		422,
		"document_not_lease",
	);
	await db.query(
		`update document_extraction_projection set grounded = '{"v": 1, "readings": [{"field": "term_months"}], "problems": []}'
		where extraction_id = $1`,
		[text.extraction_id],
	);
	const invalid = review((await read(synthetic.path))[1]).candidate;
	assert.partialDeepStrictEqual(invalid, {
		document_type: "other",
		executed: false,
		options: [],
	});
	assert.ok(!invalid.problems.includes("example_problem"));
});

async function asEngine<T>(
	settings: { job?: string; user?: string },
	run: (connection: pg.Client) => Promise<T>,
	role = "engine",
) {
	const connection = new pg.Client({
		connectionString: role === "engine" ? writerUrl : readerUrl,
	});
	await connection.connect();
	try {
		await connection.query(
			`begin; set local role ${role}; set local search_path = next_partner, next, pg_temp`,
		);
		await connection.query(
			"select set_config('engine.job', $1, true), set_config('engine.user_id', $2, true)",
			[settings.job ?? "", settings.user ?? ""],
		);
		return await run(connection);
	} finally {
		await connection.query("rollback").catch(() => undefined);
		await connection.end();
	}
}

test("imported page text or fact receipts alone read neutral while a file with no extraction history stays missing", async () => {
	for (const [method, status, pages, receipt] of [
		["text_layer", "produced", lease_pages, null],
		["legacy_fact_receipt", "receipt_only", [], {}],
	] as const) {
		const imported = await dealWithFile();
		await db.query("begin; set local engine.job = 'old_system'");
		await db.query(
			`insert into document_extraction (deal_id, document_id, extracted_at, method, extractor_version,
				model, text_format_version, status, pages, receipt, changed_at)
			values ($1, $2, now(), $3, 'imported-v1', null, 'imported-v1', $4, $5, $6, now())`,
			[imported.deal, imported.document, method, status, pages, receipt],
		);
		await db.query("commit");
		const [code, neutral] = await read(imported.path);
		assert.equal(code, 200, JSON.stringify(neutral));
		assert.partialDeepStrictEqual(neutral, {
			extraction_id: null,
			coverage: "unknown",
			base_version: null,
			target: { status: "property_unresolved", choices: [property] },
			candidate: {
				document_type: "other",
				executed: false,
				savable: false,
				options: [],
				terms: {
					executed_on: { status: "missing" },
					rent_per_sf_yr: { status: "missing" },
					suite_label: { status: "missing" },
				},
			},
		});
	}
	const empty = await dealWithFile();
	await refusal(read(empty.path), 404, "not_found");
	const word = await dealWithFile("application/msword");
	await db.query(
		`begin; set local engine.job = 'old_system';
		insert into document_extraction (deal_id, document_id, extracted_at, method, extractor_version,
			model, text_format_version, status, pages, receipt, changed_at)
		values ('${word.deal}', '${word.document}', now(), 'text_layer', 'imported-v1', null, 'imported-v1',
			'produced', array['Example page'], null, now());
		commit;`,
	);
	await refusal(read(word.path), 404, "not_found");
});

test("mail capture needs an account partner to list, extract or project a shared upload", async (t) => {
	const { deal, document } = await dealWithFile();
	const upload = randomUUID();
	const guest = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${guest}', 'person', 'Example Guest');
		insert into app_user (id, slug, is_account_partner) values ('${guest}', 'guest', false);
		${successor(deal, document, upload)}
		commit;`);
	const path = `deals/${deal}/documents/${upload}`;
	const pending = "document-extractions/pending";
	const callers = [
		{ slug: "", user: "" },
		{ slug: "guest", user: guest },
	];
	for (const { slug } of callers) {
		const caller = { ...job, for_user: slug };
		await t.test(`pending refuses ${slug || "no user"}`, () =>
			refusal(save(caller, pending, {}, "GET"), 404, "not_found"),
		);
		await t.test(`extraction refuses ${slug || "no user"}`, () =>
			refusal(extract(path, pdf(), caller), 404, "not_found"),
		);
	}

	const projected = await extracted(extract(path, pdf()));
	for (const { slug, user } of callers) {
		const settings = { job: job.job, user };
		await t.test(`projection read refuses ${slug || "no user"}`, async () => {
			const result = await asEngine(settings, (connection) =>
				connection.query(
					"select from document_extraction_projection where extraction_id = $1",
					[projected.extraction_id],
				),
			);
			assert.equal(result.rowCount, 0);
		});
		await t.test(`projection insert refuses ${slug || "no user"}`, async () => {
			const attempt = randomUUID();
			await db.query(`begin; set local engine.job = 'mail_capture';
				set local engine.user_id = '${user}';
				insert into document_extraction (id, deal_id, document_id, extracted_at, method, extractor_version,
					text_format_version, status, pages, changed_at)
				values ('${attempt}', '${deal}', '${upload}', now(), 'pdf_text', '${attempt}', 'pages-v1', 'no_text', '{}', now());
				commit;`);
			await assert.rejects(
				asEngine(settings, (connection) =>
					connection.query(
						"insert into document_extraction_projection (extraction_id, coverage) values ($1, 'no_text')",
						[attempt],
					),
				),
				/row-level security/,
			);
		});
	}
});

test("pending extraction lists the oldest 25 current deal PDFs shared or in the job's mailbox", async () => {
	const pending = (caller = job) =>
		save(caller, "document-extractions/pending", {}, "GET");
	await refusal(pending({ ...job, job: "old_system" }), 403, "unknown_job");

	const { deal, document } = await dealWithFile();
	const mailed = randomUUID();
	const replaced = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into document (id, deal_id, name, r2_key, content_type, sha256, bytes, kind, created_at) values
			('${mailed}', '${deal}', 'Mail.pdf', 'example/${mailed}', 'application/pdf', repeat('a', 64), 42, 'lease', '2000-01-01'),
			('${replaced}', '${deal}', 'Old.pdf', 'example/${replaced}', 'application/pdf', repeat('a', 64), 42, 'lease', '2000-01-01'),
			(gen_random_uuid(), '${deal}', 'Other.txt', 'example/text', 'text/plain', repeat('a', 64), 42, 'lease', '2000-01-01'),
			(gen_random_uuid(), null, 'Other.pdf', 'example/unfiled', 'application/pdf', repeat('a', 64), 42, null, '2000-01-01');
		insert into email_document (email_activity_id, document_id)
			select email_activity_id, '${mailed}' from email_document where document_id = '${document}';
		${successor(deal, replaced)}
		commit;`);
	const uploads = Array.from({ length: 26 }, () => randomUUID()).sort();
	await db.query("begin; set local engine.job = 'old_system'");
	await db.query(
		`insert into document (id, deal_id, name, r2_key, content_type, sha256, bytes, kind, created_at)
		 select id, $1, 'Upload.pdf', 'example/' || id, 'application/pdf', repeat('a', 64), 42, 'lease', '2001-01-01'
		 from unnest($2::uuid[]) as files(id)`,
		[deal, uploads.toReversed()],
	);
	await db.query("commit");
	const batch = (ids: string[]) => [
		200,
		{
			documents: ids
				.slice(0, 25)
				.map((document_id) => ({ deal_id: deal, document_id, sha256: hash })),
		},
	];
	assert.deepEqual(await pending(), batch([mailed, ...uploads]));
	assert.deepEqual(await pending({ ...job, for_user: "dell" }), batch(uploads));
	await extracted(
		extract(
			`deals/${deal}/documents/${uploads[0]}`,
			marked(lease_pages, "complete"),
		),
	);
	assert.deepEqual(await pending(), batch([mailed, ...uploads.slice(1)]));
});

test("projections respect mail links, shared uploads, the deal and real role grants", async () => {
	const { deal, document, path } = await dealWithFile();
	const text = await extracted(extract(path, marked(lease_pages, "complete")));
	const other = await dealWithFile();
	await refusal(read(other.path), 404, "not_found");
	await refusal(
		extract(other.path, pinned(text.extraction_id)),
		404,
		"not_found",
	);
	await refusal(
		extract(path, pinned(text.extraction_id, { sha256: "c".repeat(64) })),
		422,
		"sha256_mismatch",
	);
	await refusal(
		extract(path, pinned(text.extraction_id, { text_format_version: "other" })),
		409,
		"target_changed",
	);
	await refusal(
		extract(path, structured({ source_id: text.extraction_id })),
		422,
		"invalid_field_value",
		{ fields: ["sha256"] },
	);
	await refusal(
		extract(path, pinned(text.extraction_id), { ...job, for_user: "dell" }),
		404,
		"not_found",
	);
	const upload = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into document (id, deal_id, name, r2_key, content_type, sha256, bytes, kind)
		values ('${upload}', '${deal}', 'Example upload.pdf', 'example/${upload}', 'application/pdf', repeat('a', 64), 42, 'lease');
		commit;`);
	const uploadedPath = `deals/${deal}/documents/${upload}`;
	const uploaded = await extracted(
		extract(uploadedPath, marked(lease_pages, "complete")),
	);
	assert.partialDeepStrictEqual(uploaded, {
		candidate: { document_type: "lease", savable: true },
	});
	for (const user of ["joe", "dell"]) {
		const [status, result] = await save(
			{ user },
			`${uploadedPath}/lease-candidate`,
			{},
			"GET",
		);
		assert.equal(status, 200);
		assert.partialDeepStrictEqual(result, {
			extraction_id: uploaded.extraction_id,
			candidate: { document_type: "lease", savable: true },
		});
	}
	const replayed = marked(lease_pages, "complete", { extractor_version: "v2" });
	await extracted(extract(path, replayed));
	for (const user of ["joe", "dell"])
		assert.equal(
			(await save({ user }, `${path}/lease-candidate`, {}, "GET"))[0],
			200,
		);
	await db.query("begin; set local engine.job = 'old_system'");
	await db.query(
		"delete from email_mailbox where activity_id in (select email_activity_id from email_document where document_id = $1)",
		[document],
	);
	await db.query("commit");
	await refusal(extract(path, replayed), 404, "not_found");

	assert.deepEqual(
		(
			await db.query(`select
				has_table_privilege('engine', 'next.document_extraction_projection', 'select') as engine_select,
				has_table_privilege('engine', 'next.document_extraction_projection', 'insert') as engine_insert,
				has_table_privilege('engine', 'next.document_extraction_projection', 'update, delete') as engine_change,
				has_table_privilege('engine_reader', 'next.document_extraction_projection', 'select') as reader_table,
				has_table_privilege('engine_reader', 'next_partner.lease_projection', 'select') as reader_view,
				has_table_privilege('engine', 'next_partner.lease_projection', 'select') as engine_view`)
		).rows,
		[
			{
				engine_select: true,
				engine_insert: true,
				engine_change: false,
				reader_table: false,
				reader_view: true,
				engine_view: false,
			},
		],
	);
	const second = await dealWithFile();
	const projected = await extracted(
		extract(second.path, marked(lease_pages, "complete")),
	);
	const [{ joe, dell }] = await rows(
		"select (select id from app_user where slug = 'joe') as joe, (select id from app_user where slug = 'dell') as dell",
	);
	const receipts = [randomUUID(), randomUUID()];
	await db.query("begin; set local engine.job = 'mail_capture'");
	await db.query("select set_config('engine.user_id', $1, true)", [joe]);
	for (const [index, id] of receipts.entries())
		await db.query(
			`insert into document_extraction (id, deal_id, document_id, extracted_at, method, extractor_version,
				model, text_format_version, status, pages, receipt, changed_at)
			values ($1, $2, $3, now() - interval '1 hour', 'structured_extraction', $4, 'example-model', 'pages-v1',
				'receipt_only', '{}', '{"readings": []}', now())`,
			[id, second.deal, second.document, `example-v${index}`],
		);
	await db.query("commit");
	const child = (source: string) => (connection: pg.Client) =>
		connection.query(
			`insert into document_extraction_projection (extraction_id, source_id, grounded)
			values ($1, $2, '{"v": 1, "readings": [], "problems": []}')`,
			[receipts[0], source],
		);
	for (const settings of [{ user: joe }, { job: "mail_capture", user: dell }])
		await assert.rejects(
			asEngine(settings, child(projected.extraction_id)),
			/row-level security/,
		);
	const owned = { job: "mail_capture", user: joe };
	for (const source of [receipts[1] ?? "", text.extraction_id])
		await assert.rejects(asEngine(owned, child(source)), /row-level security/);
	await asEngine(owned, child(projected.extraction_id));
	const visible = (connection: pg.Client) =>
		connection
			.query(
				"select extraction_id from document_extraction_projection where extraction_id = $1",
				[projected.extraction_id],
			)
			.then(({ rows }) => rows.length);
	assert.equal(await asEngine({ user: joe }, visible), 1);
	assert.equal(await asEngine({ user: dell }, visible), 1);
	assert.equal(await asEngine({ job: "mail_capture", user: dell }, visible), 0);
	assert.equal(await asEngine({ job: "mail_capture", user: joe }, visible), 1);
	await assert.rejects(
		asEngine({ user: joe }, visible, "engine_reader"),
		/permission denied/,
	);
	const view = (connection: pg.Client) =>
		connection
			.query(
				"select coverage from next_partner.lease_projection where document_id = $1",
				[second.document],
			)
			.then(({ rows }) => rows);
	assert.deepEqual(await asEngine({ user: dell }, view, "engine_reader"), [
		{ coverage: "complete" },
	]);
	assert.deepEqual(
		await asEngine({ job: "mail_capture", user: joe }, view, "engine_reader"),
		[],
	);
	await assert.rejects(asEngine({ user: joe }, view), /permission denied/);

	await db.query(`begin; set local engine.job = 'old_system';
		delete from email_mailbox where activity_id in (
			select email_activity_id from email_document where document_id = '${second.document}');
		commit;`);
	assert.equal(await asEngine(owned, visible), 0);
	await assert.rejects(
		asEngine(owned, child(projected.extraction_id)),
		/row-level security/,
	);
});

test("the projection migration installs twice on populated old data and matches the fresh schema", async (t) => {
	const { copyTest } = await import("../test-copy.ts");
	const catalog = async (database: pg.Client) =>
		(
			await database.query(`
		select 'column' as kind, column_name as name, jsonb_build_array(ordinal_position, data_type, is_nullable, column_default) as definition
		from information_schema.columns where table_schema = 'next' and table_name = 'document_extraction_projection'
		union all
		select 'constraint', conname, to_jsonb(pg_get_constraintdef(oid)) from pg_constraint
		where conrelid = 'next.document_extraction_projection'::regclass
		union all
		select 'index', indexname, to_jsonb(indexdef) from pg_indexes
		where schemaname = 'next' and (tablename = 'document_extraction_projection' or indexname = 'document_extraction_latest_pdf')
		union all
		select 'policy', policyname, to_jsonb(p) - 'schemaname' from pg_policies p
		where schemaname = 'next' and tablename = 'document_extraction_projection'
		union all
		select 'table', relname, jsonb_build_array(relrowsecurity, relforcerowsecurity, relacl::text[], reloptions)
		from pg_class where oid in ('next.document_extraction_projection'::regclass, 'next_partner.lease_projection'::regclass)
		union all
		select 'view', 'lease_projection', to_jsonb(pg_get_viewdef('next_partner.lease_projection'::regclass))
		order by 1, 2, 3`)
		).rows;
	const fresh = await catalog(db);
	const prior = copyTest();
	await prior.setup();
	t.after(prior.cleanup);
	await prior.db.query(`drop view next_partner.lease_projection;
		drop table document_extraction_projection;
		drop index document_extraction_latest_pdf;`);
	const [deal, document, user] = [randomUUID(), randomUUID(), randomUUID()];
	await prior.db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${user}', 'person', 'Example Partner');
		insert into app_user (id, slug, is_account_partner) values ('${user}', 'joe', true);
		insert into document_kind values ('lease', 'Lease');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example deal', '${user}');
		insert into document (id, deal_id, name, r2_key, content_type, sha256, bytes, kind)
			values ('${document}', '${deal}', 'Example.pdf', 'example/${document}', 'application/pdf', repeat('a', 64), 42, 'lease');
		insert into document_extraction (deal_id, document_id, extracted_at, method, extractor_version, model,
			text_format_version, status, pages, changed_at)
		select '${deal}', '${document}', now() - make_interval(days => n), 'pdf_text', 'pdf-v' || n, null,
			'pages-v1', 'produced', array['Example text ' || n], now()
		from generate_series(1, 40) n;
		commit;`);
	const history = () =>
		prior.db.query(
			"select to_jsonb(e) as row from document_extraction e order by id",
		);
	const before = (await history()).rows;
	const migration = await readSchema("add-document-extraction-projection.sql");
	const access = await readSchema("add-uploaded-pdf-extraction-rls.sql");
	const install = async () => {
		await prior.db.query(migration);
		await promisify(execFile)("psql", [
			"-X",
			"-f",
			fileURLToPath(
				new URL(
					"../../schema/add-document-extraction-latest-pdf-index.sql",
					import.meta.url,
				),
			),
			prior.connectionString,
		]);
		for (const run of [1, 2]) {
			await prior.db.query(access);
			assert.deepEqual(
				await catalog(prior.db),
				fresh,
				`uploaded PDF policies on run ${run}`,
			);
		}
	};
	await install();
	await install();
	await prior.db.query(
		"update pg_index set indisvalid = false where indexrelid = 'document_extraction_latest_pdf'::regclass",
	);
	await install();
	assert.deepEqual((await history()).rows, before);
	assert.deepEqual(
		(
			await prior.db.query(
				"select count(*)::int as n from document_extraction_projection",
			)
		).rows,
		[{ n: 0 }],
	);
	const [{ latest }] = (
		await prior.db.query(
			"select id as latest from document_extraction where document_id = $1 order by extracted_at desc limit 1",
			[document],
		)
	).rows;
	await prior.db.query("begin; set local enable_seqscan = off");
	const plan = (
		await prior.db.query(
			`explain select pdf.id from document_extraction pdf
			where pdf.document_id = $1 and pdf.method = 'pdf_text'
			order by pdf.extracted_at desc, pdf.id desc limit 1`,
			[document],
		)
	).rows
		.map((row) => row["QUERY PLAN"])
		.join("\n");
	await prior.db.query("rollback");
	assert.match(plan, /Index (Only )?Scan using document_extraction_latest_pdf/);
	assert.doesNotMatch(plan, /Sort/);
	await prior.db.query(
		`begin; select set_config('engine.user_id', '${user}', true); set local role engine_reader;`,
	);
	assert.deepEqual(
		(
			await prior.db.query(
				"select extraction_id, coverage, pdf_grounded from next_partner.lease_projection where document_id = $1",
				[document],
			)
		).rows,
		[{ extraction_id: latest, coverage: null, pdf_grounded: null }],
	);
	await prior.db.query("rollback");
	const refused = async (values: string, pattern: RegExp) => {
		await assert.rejects(
			prior.db.query(
				`insert into document_extraction_projection (extraction_id, source_id, coverage, grounded) values ${values}`,
			),
			pattern,
		);
	};
	await refused(
		`('${randomUUID()}', null, 'complete', '{"v": 1, "readings": [], "problems": []}')`,
		/foreign key/,
	);
	await refused(`('${latest}', null, 'complete', null)`, /check constraint/);
	await refused(`('${latest}', null, 'scanned', null)`, /check constraint/);
	await refused(
		`('${latest}', '${latest}', null, '{"v": 1, "readings": [], "problems": []}')`,
		/check constraint/,
	);
	await refused(
		`('${latest}', null, 'no_text', '{"v": 1, "readings": [], "problems": []}')`,
		/check constraint/,
	);
	await refused(
		`('${latest}', null, 'partial', '{"v": 1, "readings": {}, "problems": []}')`,
		/check constraint/,
	);
});

async function fileDocument(deal: string) {
	const document = randomUUID();
	const activity = randomUUID();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into document (id, deal_id, name, r2_key, content_type, sha256, bytes, kind)
			values ('${document}', '${deal}', 'Example lease update.pdf', 'example/${document}',
				'application/pdf', repeat('b', 64), 43, 'lease');
		insert into activity (id, kind, happened_at) values ('${activity}', 'email', now());
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${activity}', '${activity}@example.test', 'sender@example.test', 'Example', 'Example body');
		insert into activity_about (activity_id, deal_id) values ('${activity}', '${deal}');
		insert into email_mailbox (activity_id, user_id) values ('${activity}', '${owner}');
		insert into email_document (email_activity_id, document_id) values ('${activity}', '${document}');
		commit;`);
	return { document, path: `deals/${deal}/documents/${document}` };
}

async function filedLeaseEvidence(deal: string, page: string) {
	const { document, path } = await fileDocument(deal);
	const extraction = await extracted(extract(path, pdf([page])));
	return { path, document, ...extraction };
}

function supplementalPage(title: string, lines: string[]) {
	return [
		title,
		"Execution Date: 2027-01-03",
		...lines,
		"LANDLORD: Example Owner",
		"By: Joan Sample",
		"TENANT: Example Tenant",
		"By: Dale Sample",
	].join("\n");
}

async function acceptedLeaseOffer(deal: string) {
	const id = randomUUID();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into offer (id, deal_id, property_id, round, from_party_id, from_role, offered_at, status,
			rent_per_sf_yr, nnn_per_sf_yr, term_months, commencement_on, ti_per_sf, free_rent_months, escalation_pct)
		values ('${id}', '${deal}', '${property}', 1, '${tenant}', 'client', now(), 'accepted',
			30, 5.25, 96, '2027-03-01', 42.75, 2.5, 3.25);
		commit;`);
	return id;
}

test("a new lease proposes accepted terms only where the PDF is silent", async () => {
	const { deal, path } = await dealWithFile();
	const id = await acceptedLeaseOffer(deal);
	const page = supplementalPage("LEASE AGREEMENT", ["Suite: 210"]);
	await accepted(extract(path, pdf([page])));
	const [, review] = await read(path);
	const terms = {
		rent_per_sf_yr: "30.00",
		nnn_per_sf_yr: "5.25",
		term_months: "96",
		commencement_on: "2027-03-01",
	};
	assert.deepEqual(review.negotiated, {
		id,
		round: 1,
		terms: { ...terms, commencement_days_after_delivery: null },
	});
	assert.partialDeepStrictEqual(review, {
		candidate: { terms: { rent_per_sf_yr: { status: "missing" } } },
		proposed: { terms },
		review_issues: [],
	});

	const conflict = await filedLeaseEvidence(
		deal,
		[
			page,
			"Commencement Date: 2027-04-01",
			"Term: 10 years",
			"Base Rent: $32 per square foot per year",
			"Base Rent: $34 per square foot per year",
			"Operating Expenses: $4.50 per square foot per year",
		].join("\n"),
	);
	assert.partialDeepStrictEqual((await read(conflict.path))[1], {
		candidate: { terms: { rent_per_sf_yr: { status: "contradictory" } } },
		proposed: {
			terms: {
				commencement_on: "2027-04-01",
				term_months: "120",
				rent_per_sf_yr: null,
				nnn_per_sf_yr: "4.50",
			},
		},
		review_issues: ["negotiated_terms_changed"],
	});
});

test("a projected commencement leaves the offer date out until the lease supplies a fixed date", async () => {
	const { deal, document, path } = await dealWithFile();
	await acceptedLeaseOffer(deal);
	const pages = lease_pages.map((page) =>
		page.replace("Commencement Date:", "Projected Commencement Date:"),
	);
	await accepted(extract(path, pdf(pages)));
	assert.partialDeepStrictEqual((await read(path))[1], {
		candidate: {
			executed: true,
			terms: {
				commencement_on: { status: "missing" },
				commencement_estimate_on: { value: "2027-01-01" },
			},
		},
		proposed: { terms: { commencement_on: null, term_months: "96" } },
	});
	const endpoint = `deals/${deal}/leases`;
	await refusal(
		save(
			partner,
			endpoint,
			saveBody(document, {
				terms: { ...terms(), commencement_on: "2027-03-01" },
			}),
		),
		422,
		"invalid_field_value",
		{ fields: ["terms.commencement_on"] },
	);
	await accepted(
		extract(
			path,
			pdf([...pages, "Commencement Date: 2027-02-01"], {
				extractor_version: "pdf-v2",
			}),
		),
	);
	assert.partialDeepStrictEqual((await read(path))[1], {
		proposed: { terms: { commencement_on: "2027-02-01" } },
	});
	await accepted(
		save(
			partner,
			endpoint,
			saveBody(document, {
				terms: { ...terms(), commencement_on: "2027-02-01" },
			}),
		),
	);
});

test("a base lease correction and an amendment keep the original concessions after a later offer", async () => {
	const { deal, document, path } = await dealWithFile();
	await acceptedLeaseOffer(deal);
	await accepted(extract(path, pdf()));
	const endpoint = `deals/${deal}/leases`;
	const lease = await accepted(save(partner, endpoint, saveBody(document)));
	const replacement = await filedLeaseEvidence(
		deal,
		supplementalPage("LEASE AGREEMENT", ["Suite: 210"]),
	);
	assert.partialDeepStrictEqual((await read(replacement.path))[1], {
		commencement_locked: "2027-01-01",
		proposed: {
			terms: { commencement_on: "2027-01-01", rent_per_sf_yr: "30.00" },
		},
	});
	await offerFor(deal, 2);
	await accepted(
		save(partner, endpoint, saveBody(document, { base_version: 1 })),
	);
	const amendment = await filedLeaseEvidence(
		deal,
		supplementalPage("FIRST AMENDMENT TO LEASE", ["Suite: 210"]),
	);
	await accepted(
		save(partner, endpoint, saveBody(amendment.document, { base_version: 2 })),
	);
	const concessions = {
		ti_per_sf: "42.75",
		free_rent_months: "2.5",
		escalation_pct: "3.25",
	};
	assert.deepEqual(
		await rows(
			`select version, ti_per_sf, free_rent_months, escalation_pct from lease_version
			where lease_id = $1 order by version`,
			[lease.lease_id],
		),
		[
			{ version: 1, ...concessions },
			{ version: 2, ...concessions },
			{ version: 3, ...concessions },
		],
	);
});

test("a signed amendment compares to saved and negotiated terms and versions only the matching suite lease", async () => {
	const a = await dealWithFile();
	const b = await dealWithFile();
	const suiteB = randomUUID();
	await db.query(
		`begin;
		set local engine.job = 'old_system';
		insert into suite (id, property_id, label) values ('${suiteB}', '${property}', '220');
		commit;`,
	);
	await offerFor(a.deal, 1, property, 30);
	for (const [entry, linkedSuite] of [
		[a, suite],
		[b, suiteB],
	] as const) {
		const pages = lease_pages.map((page) =>
			page.replace(
				"Suite: 210",
				linkedSuite === suite ? "Suite: 210" : "Suite: 220",
			),
		);
		await accepted(extract(entry.path, pdf(pages)));
		await accepted(
			save(
				partner,
				`deals/${entry.deal}/leases`,
				saveBody(entry.document, { suite_ids: [linkedSuite] }),
			),
		);
	}
	const bBefore = await rows(
		"select to_jsonb(l) as lease from current_lease l where deal_id = $1",
		[b.deal],
	);
	const oldRead = await read(a.path);
	const amendment = await filedLeaseEvidence(
		a.deal,
		supplementalPage("FIRST AMENDMENT TO LEASE", [
			"Suite: 210",
			"Expiration Date: 2037-12-31",
			"Base Rent: $34 per square foot per year",
			"Option 1 Notice: 90 days before expiration",
		]),
	);
	const [, result] = await read(amendment.path);
	assert.partialDeepStrictEqual(result, {
		calendar_changes: [
			{
				kind: "lease_commencement",
				number: null,
				before: "2027-01-01",
				after: "2027-01-01",
			},
			{
				kind: "rent_start",
				number: null,
				before: "2027-02-01",
				after: "2027-02-01",
			},
			{
				kind: "lease_end",
				number: null,
				before: "2036-12-31",
				after: "2037-12-31",
			},
			{
				kind: "option_notice",
				number: 1,
				before: "2036-09-30",
				after: "2037-10-02",
			},
		],
	});
	assert.partialDeepStrictEqual(result, {
		candidate: { document_type: "amendment", executed: true },
		prior: {
			version: 1,
			document_id: a.document,
			terms: { expiration_on: "2036-12-31" },
			evidence: {
				terms: {
					expiration_on: {
						value: "2036-12-31",
						citations: [
							{ ...quoted(1, "December 31, 2036"), method: "pdf_text" },
						],
					},
				},
			},
		},
		negotiated: { round: 1, terms: { rent_per_sf_yr: "30.00" } },
		review_issues: ["prior_terms_changed", "negotiated_terms_changed"],
		proposed: {
			terms: {
				commencement_on: "2027-01-01",
				expiration_on: "2037-12-31",
				rent_starts_on: "2027-02-01",
			},
			options: [
				{
					number: 1,
					kind: "renewal",
					notice_on: "2037-10-02",
					terms: "Example option",
				},
			],
		},
	});
	const command = saveBody(amendment.document, {
		base_version: 1,
		extraction_id: amendment.extraction_id,
		terms: {
			...terms(),
			executed_on: "2027-01-03",
			expiration_on: "2037-12-31",
			rent_per_sf_yr: "34.00",
		},
		options: [
			{
				number: 1,
				kind: "renewal",
				notice_on: "2037-10-02",
				terms: "Example option",
			},
		],
	});
	await refusal(
		save(partner, `deals/${a.deal}/leases`, {
			...command,
			idempotency_key: randomUUID(),
			suite_ids: [suiteB],
		}),
		422,
		"invalid_field_value",
		{ fields: ["suite_ids"] },
	);
	const saved = await accepted(
		save(partner, `deals/${a.deal}/leases`, command),
	);
	assert.deepEqual(saved.proposed, [
		{ kind: "lease_commencement", due_on: "2027-01-01" },
		{ kind: "rent_start", due_on: "2027-02-01" },
		{ kind: "option_notice", due_on: "2037-10-02" },
		{ kind: "lease_end", due_on: "2037-12-31" },
	]);
	assert.deepEqual(
		await rows(
			"select version, previous_version, document_id from lease_version where lease_id = $1 order by version",
			[saved.lease_id],
		),
		[
			{ version: 1, previous_version: null, document_id: a.document },
			{ version: 2, previous_version: 1, document_id: amendment.document },
		],
	);
	assert.deepEqual((await read(a.path))[1].candidate, oldRead[1].observed);
	assert.deepEqual(
		await rows(
			"select to_jsonb(l) as lease from current_lease l where deal_id = $1",
			[b.deal],
		),
		bBefore,
	);
});

test("an estimated commencement stays cited and cannot replace the signed date", async () => {
	const { deal, document, path } = await dealWithFile();
	await accepted(extract(path, pdf()));
	await accepted(save(partner, `deals/${deal}/leases`, saveBody(document)));
	const letter = await filedLeaseEvidence(
		deal,
		supplementalPage("COMMENCEMENT LETTER", [
			"Suite: 210",
			"Projected Commencement Date: 2027-02-01",
			"Delivery Date: 2027-01-03",
			"Rent Commencement: 30 days after delivery",
		]),
	);
	const [, result] = await read(letter.path);
	assert.partialDeepStrictEqual(result, {
		candidate: {
			document_type: "commencement_letter",
			terms: { commencement_estimate_on: { value: "2027-02-01" } },
		},
		commencement_locked: "2027-01-01",
		proposed: {
			terms: { commencement_on: "2027-01-01", rent_starts_on: "2027-02-02" },
		},
	});
	for (const attested_executed of [false, true])
		await refusal(
			save(
				partner,
				`deals/${deal}/leases`,
				saveBody(letter.document, {
					base_version: 1,
					attested_executed,
					terms: { ...terms(), commencement_on: "2027-02-01" },
				}),
			),
			422,
			"invalid_field_value",
			{ fields: ["terms.commencement_on"] },
		);
	assert.deepEqual(
		await rows(
			"select version, commencement_on::text from current_lease where deal_id = $1",
			[deal],
		),
		[{ version: 1, commencement_on: "2027-01-01" }],
	);
});

test("a suite-specific amendment cannot split or rewrite a saved combined lease", async () => {
	const existing = await dealWithFile();
	const suiteB = randomUUID();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into suite (id, property_id, label) values ('${suiteB}', '${property}', '230');
		commit;`);
	await accepted(extract(existing.path, pdf()));
	await accepted(
		save(
			partner,
			`deals/${existing.deal}/leases`,
			saveBody(existing.document, {
				suite_ids: [suite, suiteB],
			}),
		),
	);
	const amendment = await filedLeaseEvidence(
		existing.deal,
		supplementalPage("LEASE AMENDMENT", [
			"Suite: 210",
			"Expiration Date: 2037-12-31",
		]),
	);
	const [, result] = await read(amendment.path);
	assert.partialDeepStrictEqual(result, {
		prior: null,
		review_issues: ["lease_suite_mismatch"],
	});
	for (const suite_ids of [[suite], [suite, suiteB], [suite, suite]]) {
		await refusal(
			save(
				partner,
				`deals/${existing.deal}/leases`,
				saveBody(amendment.document, {
					base_version: 1,
					suite_ids,
				}),
			),
			422,
			"invalid_field_value",
			{ fields: ["suite_ids"] },
		);
	}
	assert.deepEqual(
		await rows(
			"select version, count(*)::int as suites from current_lease v join lease_suite s on s.lease_version_id = v.id where v.deal_id = $1 group by version",
			[existing.deal],
		),
		[{ version: 1, suites: 2 }],
	);
});

test("filed PDFs propose only their fixed deadlines, once per kind and day", async () => {
	for (const [pages, expected] of [
		[
			["LETTER OF INTENT\nExpiration Date: April 30, 2030"],
			[["loi_expiry", "2030-04-30"]],
		],
		[
			[
				"PURCHASE AND SALE AGREEMENT\nEffective Date: 2030-05-01\nInspection Deadline: 05/15/2030\nClosing Date: June 1, 2030",
			],
			[
				["phase_effective_date", "2030-05-01"],
				["due_diligence", "2030-05-15"],
				["phase_effective_date", "2030-06-01"],
			],
		],
		[
			[
				"PURCHASE CONTRACT\nDue Diligence Deadline: 2030-06-07\nEstimated Closing Date: 2030-06-30\nEffective Date: 2030-02-30",
			],
			[["due_diligence", "2030-06-07"]],
		],
		[
			[
				...lease_pages,
				"Rent Start: 2027-02-01\nOption 1 Notice Date: 2036-09-30\nOption 2 Notice: 2036-12-01",
			],
			[
				["lease_commencement", "2027-01-01"],
				["rent_start", "2027-02-01"],
				["option_notice", "2036-09-30"],
				["option_notice", "2036-12-01"],
				["lease_end", "2036-12-31"],
			],
		],
		[
			[
				"LEASE AMENDMENT\nExpiration Date: 2038-02-28\nOption 1 Notice: 30 days before expiration",
			],
			[["lease_end", "2038-02-28"]],
		],
		[
			[
				"COMMENCEMENT LETTER\nActual Commencement Date: 2027-01-15\nRent Start: 60 days after delivery",
			],
			[["lease_commencement", "2027-01-15"]],
		],
		[
			[
				"LEASE\nEstimated Commencement Date: 2027-02-01\nExpiration Date: 2030-01-01\nExpiration Date: 2031-01-01",
			],
			[],
		],
		[draft_pages, []],
		[["UNSIGNED LEASE AGREEMENT\nRent Start: 2030-02-01"], []],
		[
			["LEASE\nOption Notice Date: 2030-01-01\nOption Notice Date: 2031-01-01"],
			[
				["option_notice", "2030-01-01"],
				["option_notice", "2031-01-01"],
			],
		],
		[["ESTOPPEL CERTIFICATE\nExpiration Date: 2030-01-01"], []],
	] satisfies [string[], string[][]][]) {
		const { path, deal, document } = await dealWithFile();
		const body = marked(pages, "complete");
		await accepted(extract(path, body));
		await accepted(extract(path, body));
		await accepted(
			extract(path, marked(pages, "complete", { extractor_version: "pdf-v2" })),
		);
		assert.deepEqual(
			await rows(
				`select kind, due_on::text, document_id, status, changed_by_job
			from critical_date where deal_id = $1 order by due_on`,
				[deal],
			),
			expected.map(([kind, due_on]) => ({
				kind,
				due_on,
				document_id: document,
				status: "proposed",
				changed_by_job: "mail_capture",
			})),
			pages[0],
		);
	}
});

test("structured extraction proposes a cited lease date and rejects an estimate or invented value", async () => {
	const { path, deal } = await dealWithFile();
	const pages = [
		"LEASE\nRent shall begin on May 1, 2030.\nEstimated expiration is May 2, 2031.",
	];
	const { extraction_id } = await extracted(
		extract(path, marked(pages, "complete")),
	);
	const body = pinned(extraction_id, {
		readings: [
			{
				field: "rent_starts_on",
				value: "2030-05-01",
				...quoted(0, "May 1, 2030", pages),
				method: "structured_extraction",
			},
			{
				field: "expiration_on",
				value: "2031-05-02",
				...quoted(0, "May 2, 2031", pages),
				method: "structured_extraction",
			},
			{
				field: "commencement_on",
				value: "2030-04-30",
				...quoted(0, "May 1, 2030", pages),
				method: "structured_extraction",
			},
		],
	});
	await accepted(extract(path, body));
	await accepted(extract(path, body));
	assert.deepEqual(
		await rows(
			"select kind, due_on::text from critical_date where deal_id = $1",
			[deal],
		),
		[{ kind: "rent_start", due_on: "2030-05-01" }],
	);
});

test("a filed proposal reaches Overview, Plan and both board reads before a lease save", async () => {
	const { deal, path } = await dealWithFile();
	await accepted(extract(path, pdf(["LEASE\nRent Start: 2099-10-31"])));
	const [date] = await rows("select id from critical_date where deal_id = $1", [
		deal,
	]);
	const proposed = {
		id: date.id,
		kind: "rent_start",
		due_on: "2099-10-31",
		status: "proposed",
	};
	const source_reference = "Example signed lease.pdf · Version 1";
	const marker = {
		id: `critical-date:${date.id}`,
		on: proposed.due_on,
		status: "proposed",
		source_reference,
	};
	await nextTransaction(readerUrl, "read", async (tx) => {
		const detail = await readNextDealDetail(tx, deal);
		assert.partialDeepStrictEqual(detail, {
			next_critical_date: proposed,
			critical_dates: [{ ...proposed, source_reference }],
			plan: { rows: [marker] },
		});
		const board = await readNextBoard(tx, { partner: partner.user });
		assert.partialDeepStrictEqual(
			board.deals.find((row) => row.id === deal),
			{
				card_attention: { label: "Date proposed" },
				next_critical_date: proposed,
				timeline: { dates: [marker] },
			},
		);
	});
});

test("a structured rent start must cite rent, even when a signature date matches", async () => {
	for (const [sentence, expected] of [
		["Landlord signed this Lease on May 1, 2030", false],
		["Rent shall begin on May 1, 2030", true],
	] as const) {
		const { path, deal } = await dealWithFile();
		const pages = [`LEASE\n${sentence}`];
		const { extraction_id } = await extracted(
			extract(path, marked(pages, "complete")),
		);
		const readings = [
			"rent_starts_on",
			"commencement_on",
			"expiration_on",
			"option_notice_on",
		].map((field) => ({
			field,
			value: "2030-05-01",
			method: "structured_extraction",
			...quoted(0, "May 1, 2030", pages),
			...(field === "option_notice_on" && { option_number: 1 }),
		}));
		await accepted(extract(path, pinned(extraction_id, { readings })));
		assert.deepEqual(
			await rows(
				"select kind, due_on::text from critical_date where deal_id = $1",
				[deal],
			),
			expected ? [{ kind: "rent_start", due_on: "2030-05-01" }] : [],
			sentence,
		);
		const candidate = review((await read(path))[1]).candidate;
		assert.equal(
			candidate.terms.rent_starts_on?.status,
			expected ? "found" : "missing",
		);
	}
});

test("purchase deadlines in sentences propose only fixed inspection and closing dates", async () => {
	const { path, deal } = await dealWithFile();
	const pages = [
		"PURCHASE CONTRACT\nClosing shall occur on June 1, 2030. The inspection period ends on May 15, 2030.",
		"The estimated closing date is June 2, 2030. The due diligence period is projected to end on May 20, 2030.",
		"Signed on April 1, 2030. Closing shall occur on February 30, 2030.",
	];
	await accepted(extract(path, marked(pages, "complete")));
	assert.deepEqual(
		await rows(
			"select kind, due_on::text from critical_date where deal_id = $1 order by due_on",
			[deal],
		),
		[
			{ kind: "due_diligence", due_on: "2030-05-15" },
			{ kind: "phase_effective_date", due_on: "2030-06-01" },
		],
	);
});

test("filed LOI and lease sentences distinguish expiry, commencement, rent and option notice", async () => {
	for (const [page, expected] of [
		[
			"LETTER OF INTENT\nThis letter of intent expires on May 1, 2030. The effective date is April 1, 2030.",
			[
				["phase_effective_date", "2030-04-01"],
				["loi_expiry", "2030-05-01"],
			],
		],
		[
			"LETTER OF INTENT\nThe expiration date is May 1, 2030.",
			[["loi_expiry", "2030-05-01"]],
		],
		[
			"LEASE AGREEMENT\nThe lease commences on June 1, 2030. Rent starts on July 1, 2030. Option 1 notice is due by March 1, 2035. The lease expires on May 31, 2035.",
			[
				["lease_commencement", "2030-06-01"],
				["rent_start", "2030-07-01"],
				["option_notice", "2035-03-01"],
				["lease_end", "2035-05-31"],
			],
		],
	] satisfies [string, string[][]][]) {
		const { path, deal } = await dealWithFile();
		await accepted(extract(path, marked([page], "complete")));
		assert.deepEqual(
			await rows(
				"select kind, due_on::text from critical_date where deal_id = $1 order by due_on",
				[deal],
			),
			expected.map(([kind, due_on]) => ({ kind, due_on })),
		);
	}
});

test("a lease sentence cannot override a different expiration in the same PDF", async () => {
	const { path, deal } = await dealWithFile();
	const sentence = "The lease expires on June 30, 2035";
	const pages = [`LEASE\nExpiration Date: 2035-05-31\n${sentence}`];
	const { extraction_id } = await extracted(
		extract(path, marked(pages, "complete")),
	);
	const ends = () =>
		rows(
			"select due_on::text from critical_date where deal_id = $1 and kind = 'lease_end'",
			[deal],
		);
	assert.deepEqual(await ends(), []);
	await accepted(
		extract(
			path,
			pinned(extraction_id, {
				readings: [
					{
						field: "expiration_on",
						value: "2035-06-30",
						method: "structured_extraction",
						...quoted(0, sentence, pages),
					},
				],
			}),
		),
	);
	assert.equal(
		review((await read(path))[1]).candidate.terms.expiration_on?.status,
		"contradictory",
	);
	assert.deepEqual(await ends(), []);
});

test("lease date disagreements affect only the disputed term or numbered option", async () => {
	const { path, deal } = await dealWithFile();
	const pages = [
		[
			"LEASE",
			"Commencement Date: 2030-05-01",
			"The lease commences on June 1, 2030.",
			"Rent starts on July 1, 2030. Rent shall begin on August 1, 2030.",
			"Option 1 Notice Date: 2035-01-01",
			"Option 1 notice is due by February 1, 2035.",
			"Option 2 Notice Date: 2040-01-01",
			"Expiration Date: 2035-05-31",
			"The lease expires on May 31, 2035.",
		].join("\n"),
	];
	await accepted(extract(path, marked(pages, "complete")));
	assert.deepEqual(
		await rows(
			"select kind, due_on::text from critical_date where deal_id = $1 order by due_on",
			[deal],
		),
		[
			{ kind: "lease_end", due_on: "2035-05-31" },
			{ kind: "option_notice", due_on: "2040-01-01" },
		],
	);
});

test("an explicit obligation to start paying rent grounds a structured rent start", async () => {
	for (const sentence of [
		"Tenant shall commence paying Base Rent on July 1, 2030",
		"Base Rent shall commence on July 1, 2030",
		"Rent shall be payable beginning July 1, 2030",
		"The rent start date is July 1, 2030",
	]) {
		const { path, deal } = await dealWithFile();
		const pages = [`LEASE\n${sentence}`];
		const { extraction_id } = await extracted(
			extract(path, marked(pages, "complete")),
		);
		await accepted(
			extract(
				path,
				pinned(extraction_id, {
					readings: [
						{
							field: "rent_starts_on",
							value: "2030-07-01",
							method: "structured_extraction",
							...quoted(0, sentence, pages),
						},
					],
				}),
			),
		);
		assert.deepEqual(
			await rows(
				"select kind, due_on::text from critical_date where deal_id = $1",
				[deal],
			),
			[{ kind: "rent_start", due_on: "2030-07-01" }],
			sentence,
		);
		assert.equal(
			review((await read(path))[1]).candidate.terms.rent_starts_on?.status,
			"found",
			sentence,
		);
	}
});

test("a partner's attestation records a scanned lease the reader cannot confirm and loosens no other check", async () => {
	const { deal, document, path } = await dealWithFile();
	await extracted(extract(path, marked(["", "\u0085"], "no_text")));
	const endpoint = `deals/${deal}/leases`;
	const attested = (extra = {}) =>
		saveBody(document, { attested_executed: true, ...extra });
	for (const unattested of [{}, { attested_executed: false }])
		await refusal(
			save(partner, endpoint, saveBody(document, unattested)),
			422,
			"document_not_lease",
		);
	await refusal(save(job, endpoint, attested()), 403, "unknown_job");
	await refusal(
		save(partner, endpoint, attested({ attested_executed: "yes" })),
		422,
		"invalid_field_value",
		{ fields: ["attested_executed"] },
	);
	await refusal(
		save(partner, endpoint, attested({ base_version: 1 })),
		409,
		"version_conflict",
		{ current_version: null },
	);
	await refusal(
		save(partner, endpoint, attested({ extraction_id: randomUUID() })),
		409,
		"target_changed",
	);
	for (const premises of [
		{ property_id: otherProperty },
		{ suite_ids: [otherSuite] },
	])
		await refusal(
			save(partner, endpoint, attested(premises)),
			422,
			"property_unresolved",
			{ choices: [property] },
		);
	await refusal(
		save(
			partner,
			endpoint,
			attested({ terms: { ...terms(), expiration_on: "2026-10-16" } }),
		),
		422,
		"database_refused_the_statement",
		{ rule: "lease_dates_in_order" },
	);
	const amendment = await filedLeaseEvidence(
		deal,
		["FIRST AMENDMENT TO LEASE", "Suite: 210"].join("\n"),
	);
	await refusal(
		save(
			partner,
			endpoint,
			saveBody(amendment.document, { attested_executed: true }),
		),
		422,
		"invalid_field_value",
		{ fields: ["suite_ids"] },
	);
	assert.deepEqual(
		await rows("select from lease where deal_id = $1", [deal]),
		[],
	);

	const body = attested();
	const lease = await accepted(save(partner, endpoint, body));
	const proposed = [
		{ kind: "lease_commencement", due_on: "2027-01-01" },
		{ kind: "rent_start", due_on: "2027-02-01" },
		{ kind: "option_notice", due_on: "2036-09-30" },
		{ kind: "lease_end", due_on: "2036-12-31" },
	];
	assert.deepEqual(lease.proposed, proposed);
	assert.deepEqual(await save(partner, endpoint, body), [201, lease]);
	assert.deepEqual(
		await rows(
			`select v.version, v.document_id, v.changed_by_user_id, v.changed_by_job,
				c.changed_by_user_id as change_user,
				(select array_agg(suite_id) from lease_suite where lease_version_id = v.id) as suites
			from lease_version v
			join change c on c.table_name = 'lease_version' and c.action = 'insert' and c.record ->> 'id' = v.id::text
			where v.id = $1`,
			[lease.lease_version_id],
		),
		[
			{
				version: 1,
				document_id: document,
				changed_by_user_id: owner,
				changed_by_job: null,
				change_user: owner,
				suites: [suite],
			},
		],
	);
	assert.deepEqual(
		await rows(
			"select kind, due_on::text, status from critical_date where lease_version_id = $1 order by due_on, kind",
			[lease.lease_version_id],
		),
		proposed.map((date) => ({ ...date, status: "proposed" })),
	);
});

test("an attested unread or draft file versions the lease with the partner's commencement while amendments keep their rules", async () => {
	const { deal, document, path } = await dealWithFile();
	const endpoint = `deals/${deal}/leases`;
	await accepted(extract(path, pdf()));
	await accepted(save(partner, endpoint, saveBody(document)));
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal_property (deal_id, property_id) values ('${deal}', '${otherProperty}');
		commit;`);
	const revision = (
		document_id: string,
		base_version: number,
		commencement_on: string,
		extra = {},
	) =>
		saveBody(document_id, {
			base_version,
			terms: { ...terms(), commencement_on },
			...extra,
		});

	const unread = await fileDocument(deal);
	await refusal(
		save(partner, endpoint, revision(unread.document, 1, "2027-03-01")),
		422,
		"document_not_lease",
	);
	await refusal(
		save(
			partner,
			endpoint,
			revision(unread.document, 1, "2027-03-01", {
				attested_executed: true,
				suite_ids: [],
			}),
		),
		422,
		"invalid_field_value",
		{ fields: ["suite_ids"] },
	);
	const second = await accepted(
		save(
			partner,
			endpoint,
			revision(unread.document, 1, "2027-03-01", { attested_executed: true }),
		),
	);
	assert.equal(second.version, 2);

	const draft = await filedLeaseEvidence(
		deal,
		[
			"LEASE AGREEMENT",
			"DRAFT FOR DISCUSSION",
			"Commencement Date: 2027-04-01",
			"Expiration Date: 2036-12-31",
		].join("\n"),
	);
	await refusal(
		save(partner, endpoint, revision(draft.document, 2, "2027-04-01")),
		422,
		"document_not_executed",
	);
	const third = await accepted(
		save(
			partner,
			endpoint,
			revision(draft.document, 2, "2027-04-01", { attested_executed: true }),
		),
	);
	assert.partialDeepStrictEqual(third.proposed, [
		{ kind: "lease_commencement", due_on: "2027-04-01" },
	]);

	const amendment = await filedLeaseEvidence(
		deal,
		[
			"FIRST AMENDMENT TO LEASE",
			"Suite: 210",
			"Expiration Date: 2037-12-31",
		].join("\n"),
	);
	await refusal(
		save(
			partner,
			endpoint,
			revision(amendment.document, 3, "2027-04-01", {
				terms: {
					...terms(),
					commencement_on: "2027-04-01",
					expiration_on: "2037-12-31",
				},
				options: [],
			}),
		),
		422,
		"document_not_executed",
	);
	const fourth = await accepted(
		save(
			partner,
			endpoint,
			revision(amendment.document, 3, "2027-04-01", {
				attested_executed: true,
				terms: {
					...terms(),
					commencement_on: "2027-04-01",
					expiration_on: "2037-12-31",
				},
				options: [],
			}),
		),
	);
	assert.deepEqual(
		await rows(
			`select v.version, v.commencement_on::text, v.changed_by_user_id,
				(select array_agg(o.number) from lease_option o where o.lease_version_id = v.id) as options
			from lease_version v join lease l on l.id = v.lease_id
			where l.deal_id = $1 order by v.version`,
			[deal],
		),
		[
			{
				version: 1,
				commencement_on: "2027-01-01",
				changed_by_user_id: owner,
				options: [1],
			},
			{
				version: 2,
				commencement_on: "2027-03-01",
				changed_by_user_id: owner,
				options: [1],
			},
			{
				version: 3,
				commencement_on: "2027-04-01",
				changed_by_user_id: owner,
				options: [1],
			},
			{
				version: 4,
				commencement_on: "2027-04-01",
				changed_by_user_id: owner,
				options: [1],
			},
		],
	);
	assert.equal(fourth.version, 4);
});
