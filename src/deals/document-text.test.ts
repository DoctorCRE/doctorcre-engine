import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { DocumentText } from "../../shared/documents.ts";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, request } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const deal = id(10);
const otherDeal = id(11);
const partner = { user: "alex" };
const pages = ["First line\nSecond line", "", "Last page"];
const earlierExtraction = id(32);
const newestExtraction = id(33);
const unavailableExtraction = id(34);
const otherDealExtraction = id(35);

before(async () => {
	await setup();
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${id(1)}', 'person', 'Alex Example'), ('${id(2)}', 'person', 'Casey Example');
		insert into app_user (id, slug) values ('${id(1)}', 'alex'), ('${id(2)}', 'casey');
		insert into deal (id, name, owner_user_id) values
			('${deal}', 'Example lease', '${id(1)}'), ('${otherDeal}', 'Example purchase', '${id(2)}');
		insert into document_kind (slug, label) values ('other', 'Other');
		insert into document (id, deal_id, name, r2_key, content_type, sha256, bytes, kind)
			select doc.id, doc.deal_id, 'Example.pdf', 'example/' || doc.id, 'application/pdf',
				repeat('a', 64), 12, 'other'
			from (values
				('${id(20)}'::uuid, '${deal}'::uuid), ('${id(21)}', '${deal}'), ('${id(22)}', '${deal}'),
				('${id(23)}', '${deal}'), ('${id(24)}', '${deal}'), ('${id(25)}', '${deal}'),
				('${id(26)}', '${otherDeal}'), ('${id(27)}', '${deal}')
			) doc(id, deal_id);
		insert into document (id, deal_id, name, r2_key, content_type, sha256, bytes, kind, version, supersedes_id)
		values ('${id(28)}', '${deal}', 'Example.pdf', 'example/version-2', 'application/pdf',
			repeat('b', 64), 13, 'other', 2, '${id(25)}');
		insert into document_extraction
			(document_id, deal_id, extracted_at, created_at, method, extractor_version, text_format_version, status, pages, receipt)
		values
			('${id(20)}', '${deal}', '2026-01-02', '2026-01-04', 'text_layer', 'v1', 'page-text.v1',
				'produced', array[E'First line\\nSecond line', '', 'Last page'], null),
			('${id(21)}', '${deal}', '2026-01-02', '2026-01-04', 'text_layer', 'v1', 'page-text.v1',
				'no_text', array[' ', ''], null),
			('${id(22)}', '${deal}', '2026-01-02', '2026-01-04', 'text_layer', 'v1', 'page-text.v1',
				'unavailable', '{}', null),
			('${id(23)}', '${deal}', '2026-01-02', '2026-01-04', 'legacy_fact_receipt', 'v1', 'fact-receipt.v1',
				'receipt_only', '{}', '{"note":"Example receipt"}');
		insert into document_extraction
			(id, document_id, deal_id, extracted_at, created_at, method, extractor_version, text_format_version, status, pages, receipt)
		values
			('${id(31)}', '${id(27)}', '${deal}', '2026-01-02', '2026-01-04', 'text_layer', 'v1', 'page-text.v1', 'produced', array['Higher id'], null),
			('${id(30)}', '${id(27)}', '${deal}', '2026-01-02', '2026-01-04', 'text_layer', 'v2', 'page-text.v1', 'produced', array['Lower id'], null),
			('${earlierExtraction}', '${id(25)}', '${deal}', '2026-01-02', '2026-01-06', 'text_layer', 'v1', 'page-text.v1',
				'produced', array['Older text stored later', '', 'Clause 📄'], null),
			('${newestExtraction}', '${id(25)}', '${deal}', '2026-01-03', '2026-01-04', 'text_layer', 'v2', 'page-text.v1',
				'produced', array['Newest usable text'], null),
			('${unavailableExtraction}', '${id(25)}', '${deal}', '2026-01-04', '2026-01-05', 'text_layer', 'v3', 'page-text.v1',
				'unavailable', '{}', null),
			('${otherDealExtraction}', '${id(26)}', '${otherDeal}', '2026-01-02', '2026-01-04', 'text_layer', 'v1', 'page-text.v1',
				'produced', array['Text on a different deal'], null);
		commit;`);
});

after(async () => {
	await db.query("rollback");
	await cleanup();
});

const binding = { DEALS_READ_SCHEMA: "next" };
const read = (dealId: string, documentId: string, caller = partner) =>
	request(caller, `deals/${dealId}/documents/${documentId}/text`, {}, binding);

const extractionDetails = async (
	document: string,
	id: string | null,
	caller = partner,
	dealId = deal,
) => {
	const query = id === null ? "include_extraction=true" : `extraction_id=${id}`;
	const response = await request(
		caller,
		`deals/${dealId}/documents/${document}/text?${query}`,
		{},
		binding,
	);
	if (response.status === 404) {
		assert.partialDeepStrictEqual(await response.json(), {
			error: "not_found",
		});
		return null;
	}
	assert.equal(response.status, 200);
	return response.json();
};

test("both partners can pin the newest extraction and reopen an earlier one", async () => {
	for (const caller of [partner, { user: "casey" }]) {
		assert.deepEqual(await extractionDetails(id(25), null, caller), {
			document_id: id(25),
			content_hash: "a".repeat(64),
			extraction_id: newestExtraction,
			pages: ["Newest usable text"],
		});
		assert.deepEqual(
			await extractionDetails(id(25), earlierExtraction, caller),
			{
				document_id: id(25),
				content_hash: "a".repeat(64),
				extraction_id: earlierExtraction,
				pages: ["Older text stored later", "", "Clause 📄"],
			},
		);
	}
});

test("exact text requires a produced extraction of the requested file version and deal", async () => {
	assert.equal(await extractionDetails(id(25), unavailableExtraction), null);
	assert.equal(await extractionDetails(id(25), otherDealExtraction), null);
	assert.equal(await extractionDetails(id(28), earlierExtraction), null);
	assert.equal(
		await extractionDetails(id(25), earlierExtraction, partner, otherDeal),
		null,
	);
	assert.equal(await extractionDetails(id(25), id(99)), null);
	assert.deepEqual(await extractionDetails(id(28), null), {
		document_id: id(28),
		content_hash: "b".repeat(64),
		extraction_id: null,
		pages: [],
	});
});

test("either partner can read the ordered pages, including blank pages", async () => {
	for (const caller of [partner, { user: "casey" }]) {
		const response = await read(deal, id(20), caller);
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), { pages } satisfies DocumentText);
	}
});

for (const [status, n] of Object.entries({
	no_text: 21,
	unavailable: 22,
	receipt_only: 23,
	"no attempt": 24,
})) {
	test(`a document with ${status} returns empty pages`, async () => {
		const response = await read(deal, id(n));
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), { pages: [] });
	});
}

test("the newest produced extraction wins by extraction time", async () => {
	const response = await read(deal, id(25));
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { pages: ["Newest usable text"] });
});

test("the highest extraction id wins when extraction times match", async () => {
	const response = await read(deal, id(27));
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { pages: ["Higher id"] });
});

test("a document can only be read on the deal it belongs to", async () => {
	const allowed = await read(otherDeal, id(26));
	assert.equal(allowed.status, 200);
	assert.deepEqual(await allowed.json(), {
		pages: ["Text on a different deal"],
	});

	const refused = await read(deal, id(26));
	assert.equal(refused.status, 404);
	assert.partialDeepStrictEqual(await refused.json(), { error: "not_found" });
});

test("a session without deal page access cannot read a deal's document text", async () => {
	const caller = { user: "unprovisioned" };
	const detail = await request(caller, `deals/${deal}`, {}, binding);
	assert.equal(detail.status, 422);
	const refused = await read(deal, id(20), caller);
	assert.equal(refused.status, detail.status);
	assert.partialDeepStrictEqual(await refused.json(), {
		error: "unauthenticated",
	});
	assert.equal((await read(deal, id(20))).status, 200);
});

test("the exact extraction read requires a provisioned partner", async () => {
	const response = await request(
		{ user: "unprovisioned" },
		`deals/${deal}/documents/${id(25)}/text?extraction_id=${earlierExtraction}`,
		{},
		binding,
	);
	assert.equal(response.status, 422);
	assert.partialDeepStrictEqual(await response.json(), {
		error: "unauthenticated",
	});
});

test("a request cannot name more than one extraction", async () => {
	const response = await request(
		partner,
		`deals/${deal}/documents/${id(25)}/text?extraction_id=${earlierExtraction}&extraction_id=${newestExtraction}`,
		{},
		binding,
	);
	assert.equal(response.status, 400);
	assert.partialDeepStrictEqual(await response.json(), {
		error: "invalid_field_value",
		fields: ["extraction_id"],
	});
});

test("a lead's signed-in viewer reads the chip's exact file and extraction", async () => {
	const lead = id(41);
	const otherLead = id(42);
	const first = id(43);
	const successor = id(44);
	const unextracted = id(45);
	const exact = id(46);
	const newer = id(47);
	await db.query(`begin; set local engine.job = 'old_system';
		insert into role values ('lead', 'Lead');
		insert into stage (role, slug, label) values ('lead', 'new', 'New');
		insert into how_found values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values
			('${lead}', 'person', 'Example Lead', 'referral'), ('${otherLead}', 'person', 'Other Example Lead', 'referral');
		insert into party_role (party_id, role, stage) values
			('${lead}', 'lead', 'new'), ('${otherLead}', 'lead', 'new');
		insert into document (id, name, r2_bucket, r2_key, content_type, sha256, bytes) values
			('${first}', 'First.pdf', 'deal_documents', 'sample/v1', 'application/pdf', repeat('a', 64), 12),
			('${successor}', 'Second.pdf', 'deal_documents', 'sample/v2', 'application/pdf', repeat('b', 64), 12),
			('${unextracted}', 'Scan.png', 'deal_documents', 'sample/scan', 'image/png', repeat('c', 64), 12);
		insert into lead_document (document_id, lead_id, kind) values
			('${first}', '${lead}', 'other'), ('${unextracted}', '${lead}', 'other');
		insert into lead_document (document_id, lead_id, kind, version, supersedes_id)
		values ('${successor}', '${lead}', 'other', 2, '${first}');
		insert into document_extraction
			(id, document_id, extracted_at, method, extractor_version, text_format_version, status, pages)
		values
			('${exact}', '${first}', '2026-02-01', 'text_layer', 'v1', 'page-text.v1', 'produced', array['Earlier', '', 'Page three']),
			(gen_random_uuid(), '${first}', '2026-02-02', 'text_layer', 'v2', 'page-text.v1', 'produced', array['Later extraction of first file']),
			('${newer}', '${successor}', '2026-02-03', 'text_layer', 'v1', 'page-text.v1', 'produced', array['New file version']);
		commit;`);
	const open = (
		record: string,
		doc: string,
		extraction?: string,
		caller = { user: "casey" },
	) =>
		request(
			caller,
			`leads/${record}/documents/${doc}/text?${extraction ? `extraction_id=${extraction}` : "include_extraction=true"}`,
			{},
			{ LEADS_READ_SCHEMA: "next" },
		);
	const response = await open(lead, first, exact);
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), {
		document_id: first,
		content_hash: "a".repeat(64),
		extraction_id: exact,
		pages: ["Earlier", "", "Page three"],
	});
	assert.equal((await open(lead, first, newer)).status, 404);
	assert.equal((await open(otherLead, first, exact)).status, 404);
	assert.equal(
		(await open(lead, first, exact, { user: "unprovisioned" })).status,
		422,
	);
	assert.deepEqual(await (await open(lead, unextracted)).json(), {
		document_id: unextracted,
		content_hash: "c".repeat(64),
		extraction_id: null,
		pages: [],
	});
	await assert.rejects(
		db.query(`begin; set local engine.job = 'old_system';
		update document set deal_id = '${deal}', kind = 'other' where id = '${first}'`),
		{ constraint: "lead_document_keeps_record" },
	);
	await db.query("rollback");
	assert.equal((await open(lead, first, exact)).status, 200);
	await db.query(`begin; set local engine.job = 'old_system';
		select merge_party('${lead}', '${otherLead}'); commit;`);
	assert.equal((await open(lead, first, exact)).status, 404);
	assert.deepEqual(await (await open(otherLead, successor, newer)).json(), {
		document_id: successor,
		content_hash: "b".repeat(64),
		extraction_id: newer,
		pages: ["New file version"],
	});
});
