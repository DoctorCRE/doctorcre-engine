import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import fixture from "../../docs/deal-capture-plan-linking/replay-starting-state.json" with {
	type: "json",
};
import { readDocRecord } from "../doc-reads.ts";
import { nextTransaction } from "../next-connection.ts";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, save, readerUrl } = doorTest();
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

async function dealWithFile() {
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
				'application/pdf', repeat('a', 64), 42, 'lease');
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
	await refusal(extract(path, structured()), 409, "parsing_sufficient");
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
				"select status, pages, model from document_extraction where deal_id = $1",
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
		candidate: {
			savable: true,
			terms: {
				expiration_on: {
					status: "found",
					value: "2036-12-31",
					citations: [
						{ page: 1, start: 46, end: 63, method: "structured_extraction" },
					],
				},
			},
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
) {
	const id = randomUUID();
	await db.query(`begin;
		set local engine.job = 'old_system';
		update offer set status = 'superseded' where deal_id = '${deal}' and status = 'accepted';
		insert into offer (id, deal_id, property_id, round, from_party_id, from_role, offered_at, status)
		values ('${id}', '${deal}', '${acceptedProperty}', ${round}, '${tenant}', 'client', now(), 'accepted');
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
		where deal_id = '${deal}' and kind = 'lease_commencement';
		insert into deal_property (deal_id, property_id) values ('${deal}', '${otherProperty}');
		commit;`);
	await offerFor(deal, 2, otherProperty);
	const amendments = await Promise.all([
		save(
			partner,
			endpoint,
			saveBody(document, {
				base_version: 1,
				terms: { ...terms(), commencement_on: "2027-01-02" },
			}),
		),
		save(
			partner,
			endpoint,
			saveBody(document, {
				base_version: 1,
				terms: { ...terms(), commencement_on: "2027-01-03" },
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
				"select status from critical_date where deal_id = $1 and kind = 'lease_commencement' order by due_on",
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
		assert.equal(
			(await db.query("select from critical_date where deal_id = $1", [deal]))
				.rowCount,
			0,
		);
	}
});
