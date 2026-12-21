import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { doorTest } from "../test-door.ts";
import {
	type DocumentConverter,
	readUnreadDocuments,
} from "./document-reading.ts";

const { db, setup, cleanup, request, writerUrl } = doorTest();
const deal = "00000000-0000-4000-8000-000000000010";
const partner = { user: "alex" };
const types = {
	pdf: "application/pdf",
	docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	png: "image/png",
	jpeg: "image/jpeg",
} as const;

const stored = new Map<string, { data: Uint8Array; type?: string }>();
const metadata = ({ type }: { type?: string }) =>
	type ? { contentType: type } : {};
const bucket = {
	async head(key: string) {
		const file = stored.get(key);
		return file
			? { size: file.data.length, httpMetadata: metadata(file) }
			: null;
	},
	async get(key: string) {
		const file = stored.get(key);
		return file
			? {
					body: new Blob([file.data]).stream(),
					httpMetadata: metadata(file),
				}
			: null;
	},
};

type Answer = Awaited<ReturnType<DocumentConverter["toMarkdown"]>>;
const answers = new Map<string, Answer | Error>();
const sent: { name: string; type: string; text: string }[] = [];
const AI: DocumentConverter = {
	async toMarkdown({ name, blob }) {
		sent.push({ name, type: blob.type, text: await blob.text() });
		const answer = answers.get(name) ?? {
			format: "markdown",
			data: `# ${name}\n\nRead text`,
		};
		if (answer instanceof Error) throw answer;
		return answer;
	},
};
const bindings = { DEAL_DOCUMENTS: bucket, AI };
const sweep = () =>
	readUnreadDocuments({ AI, DEAL_DOCUMENTS: bucket, writer: writerUrl });

before(async () => {
	await setup();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('00000000-0000-4000-8000-000000000001', 'person', 'Alex Example');
		insert into app_user (id, slug, is_account_partner) values ('00000000-0000-4000-8000-000000000001', 'alex', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '00000000-0000-4000-8000-000000000001');
		insert into document_kind values ('lease', 'Lease'), ('other', 'Other');
		commit;`);
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});
beforeEach(() => {
	sent.length = 0;
	answers.clear();
});

function put(label: string, type: string) {
	const data = new TextEncoder().encode(`${label} ${randomUUID()}`);
	const sha256 = createHash("sha256").update(data).digest("hex");
	stored.set(`sha256/${sha256}`, { data, type });
	return { sha256, bytes: data.length };
}

async function file(name: string, type: string) {
	const waits: Promise<unknown>[] = [];
	const response = await request(
		partner,
		`deals/${deal}/documents`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				sha256: put(name, type).sha256,
				name,
				kind: "lease",
			}),
		},
		bindings,
		{
			waitUntil: (work: Promise<unknown>) => waits.push(work),
			passThroughOnException: () => undefined,
			props: {},
		},
	);
	const body: { document_id: string } = await response.json();
	await Promise.all(waits);
	return { status: response.status, document: body.document_id };
}

async function extractions(document: string) {
	const { rows } = await db.query<{
		method: string;
		status: string;
		pages: string[];
		text_length: number;
	}>(
		`select method, status, pages, length(array_to_string(pages, ''))::int as text_length
		from document_extraction where document_id = $1`,
		[document],
	);
	return rows;
}

async function insertFiles(at: string, count: number, bytes = 42) {
	const hashes = Array.from(
		{ length: count },
		(_, n) => put(`Backlog ${n}`, types.docx).sha256,
	);
	await db.query("begin; set local engine.job = 'old_system'");
	const { rows } = await db.query<{ id: string }>(
		`insert into document (deal_id, name, r2_bucket, r2_key, content_type, sha256, bytes, kind, created_at)
		select $1, 'Backlog ' || (n - 1) || '.docx', 'deal_documents', 'sha256/' || sha256, $2, sha256, $3, 'other',
			$4::timestamptz + make_interval(secs => n)
		from unnest($5::text[]) with ordinality as files(sha256, n) order by n
		returning id`,
		[deal, types.docx, bytes, at, hashes],
	);
	await db.query("commit");
	return rows.map(({ id }) => id);
}

async function insertFile(
	name: string,
	type: string,
	data: Uint8Array,
	objectType?: string,
) {
	const sha256 = createHash("sha256").update(data).digest("hex");
	stored.set(`sha256/${sha256}`, {
		data,
		...(objectType && { type: objectType }),
	});
	await db.query("begin; set local engine.job = 'old_system'");
	const {
		rows: [row],
	} = await db.query<{ id: string }>(
		`insert into document (deal_id, name, r2_bucket, r2_key, content_type, sha256, bytes, kind)
		values ($1, $2, 'deal_documents', 'sha256/' || $3, $4, $3, $5, 'other')
		returning id`,
		[deal, name, sha256, type, data.length],
	);
	await db.query("commit");
	assert.ok(row);
	return row.id;
}

test("filing a PDF, Word file or workbook reads its text for the deal's text view", async () => {
	for (const [name, type] of [
		["Lease.pdf", types.pdf],
		["Term sheet.docx", types.docx],
		["Rent roll.xlsx", types.xlsx],
	] as const) {
		const { status, document } = await file(name, type);
		assert.equal(status, 201);
		assert.deepEqual(
			sent.map(({ name, type }) => ({ name, type })),
			[{ name, type }],
		);
		assert.match(sent[0]?.text ?? "", new RegExp(`^${name} `));
		sent.length = 0;
		const text = await request(
			partner,
			`deals/${deal}/documents/${document}/text`,
			{},
		);
		assert.deepEqual(await text.json(), { pages: [`# ${name}\n\nRead text`] });
		assert.deepEqual(
			(await extractions(document)).map(({ method, status }) => ({
				method,
				status,
			})),
			[{ method: "markdown", status: "produced" }],
		);
	}
});

test("a scan without a text layer is read as no text", async () => {
	answers.set("Scan.pdf", { format: "markdown", data: " \n\t \n" });
	const { status, document } = await file("Scan.pdf", types.pdf);
	assert.equal(status, 201);
	assert.deepEqual(
		(await extractions(document)).map(({ status, pages }) => ({
			status,
			pages,
		})),
		[{ status: "no_text", pages: [] }],
	);
});

test("images are never sent to the converter, at filing or on the sweep", async () => {
	const png = await file("Site photo.png", types.png);
	const jpeg = await file("Floor plan.jpeg", types.jpeg);
	assert.deepEqual([png.status, jpeg.status], [201, 201]);
	await sweep();
	assert.deepEqual(sent, []);
	assert.deepEqual(await extractions(png.document), []);
	assert.deepEqual(await extractions(jpeg.document), []);
});

test("a file named for an image or holding image bytes is stored unreadable without the converter", async () => {
	await sweep();
	sent.length = 0;
	const named = await file("Floor plan.webp", types.pdf);
	assert.equal(named.status, 201);
	const text = (data: string) => new TextEncoder().encode(data);
	const signed = (signature: number[]) =>
		Uint8Array.from([...signature, ...text(randomUUID())]);
	const pdf = () => text(`%PDF-1.7 ${randomUUID()}`);
	const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
	const svg = `<?xml version="1.0"?>\n<!-- ${randomUUID()} -->\n<svg xmlns="http://www.w3.org/2000/svg"/>`;
	const imported = [
		await insertFile("Imported.pdf", types.pdf, signed(png), types.png),
		await insertFile("Imported scan.pdf", types.pdf, signed(png)),
		await insertFile("Scan.docx", types.docx, signed([0xff, 0xd8, 0xff, 0xe0])),
		await insertFile(
			"Site.pdf",
			types.pdf,
			signed([...text("RIFF"), 0, 0, 0, 0, ...text("WEBP")]),
		),
		await insertFile("Photo.pdf", types.pdf, pdf(), "image/webp"),
		await insertFile("Plan.TIFF", types.pdf, pdf(), types.pdf),
		await insertFile("Logo.xml", "application/xml", text(svg)),
	];
	await sweep();
	await sweep();
	assert.deepEqual(sent, []);
	for (const document of [named.document, ...imported])
		assert.deepEqual(
			(await extractions(document)).map(({ status }) => status),
			["unavailable"],
		);
});

test("an SVG saved as UTF-16 is stored unreadable without the converter", async () => {
	await sweep();
	sent.length = 0;
	const utf16 = (littleEndian: boolean) => {
		const svg = `<?xml version="1.0" encoding="UTF-16"?>\n<!-- ${randomUUID()} -->\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n<svg xmlns="http://www.w3.org/2000/svg"/>`;
		const data = new DataView(new ArrayBuffer(2 + svg.length * 2));
		data.setUint16(0, 0xfeff, littleEndian);
		for (let at = 0; at < svg.length; at += 1)
			data.setUint16(2 + at * 2, svg.charCodeAt(at), littleEndian);
		return new Uint8Array(data.buffer);
	};
	const drawings = [
		await insertFile("Drawing.xml", "application/xml", utf16(true)),
		await insertFile("Drawing.xml", "application/xml", utf16(false)),
	];
	await sweep();
	assert.deepEqual(sent, []);
	for (const document of drawings)
		assert.deepEqual(
			(await extractions(document)).map(({ status }) => status),
			["unavailable"],
		);
});

test("only a HEIF or AVIF file type box marks bytes as an image", async () => {
	await sweep();
	sent.length = 0;
	const text = (data: string) => new TextEncoder().encode(data);
	const box = (type: string, brands: string) =>
		Uint8Array.from([
			0,
			0,
			0,
			8 + brands.length,
			...text(`${type}${brands}${randomUUID()}`),
		]);
	const images = [
		await insertFile(
			"Photo.pdf",
			types.pdf,
			box("ftyp", "heic\0\0\0\0mif1heic"),
		),
		await insertFile(
			"Render.pdf",
			types.pdf,
			box("ftyp", "avif\0\0\0\0avifmif1miaf"),
		),
	];
	const readable = [
		await insertFile(
			"Rent roll.csv",
			"text/csv",
			text(`A012ftyp,1200\n${randomUUID()}`),
		),
		await insertFile(
			"Unit mix.csv",
			"text/csv",
			text(`A012ftypheic,1200\n${randomUUID()}`),
		),
		await insertFile(
			"Walkthrough.pdf",
			types.pdf,
			box("ftyp", "isom\0\0\0\0isomiso2"),
		),
		await insertFile(
			"Survey.pdf",
			types.pdf,
			box("free", "heic\0\0\0\0mif1heic"),
		),
	];
	await sweep();
	assert.deepEqual(sent.map(({ name }) => name).sort(), [
		"Rent roll.csv",
		"Survey.pdf",
		"Unit mix.csv",
		"Walkthrough.pdf",
	]);
	for (const document of images)
		assert.deepEqual(
			(await extractions(document)).map(({ status }) => status),
			["unavailable"],
		);
	for (const document of readable)
		assert.deepEqual(
			(await extractions(document)).map(({ status }) => status),
			["produced"],
		);
});

test("the converter gets the file's own extension whatever its name says", async () => {
	const { document } = await file("Signed lease", types.pdf);
	await insertFile(
		"Rent roll.final",
		types.docx,
		new TextEncoder().encode(`Rent roll ${randomUUID()}`),
	);
	await sweep();
	assert.deepEqual(
		sent.map(({ name, type }) => ({ name, type })),
		[
			{ name: "Signed lease.pdf", type: types.pdf },
			{ name: "Rent roll.docx", type: types.docx },
		],
	);
	assert.equal((await extractions(document))[0]?.status, "produced");
});

test("long text is cut to the stored limit without splitting a character", async () => {
	answers.set("Long.pdf", {
		format: "markdown",
		data: `${"a".repeat(499_999)}📄${"b".repeat(100)}`,
	});
	answers.set("Nul.docx", { format: "markdown", data: "Clause\0 one" });
	const long = await file("Long.pdf", types.pdf);
	const nul = await file("Nul.docx", types.docx);
	const [read] = await extractions(long.document);
	assert.deepEqual(
		[read?.status, read?.text_length, read?.pages[0]?.endsWith("a")],
		["produced", 499_999, true],
	);
	assert.deepEqual(
		(await extractions(nul.document)).map(({ pages }) => pages),
		[["Clause one"]],
	);
});

test("a file the converter refuses is stored unreadable, filing still succeeds and the sweep leaves it", async () => {
	answers.set("Broken.xlsx", { format: "error", error: "Example failure" });
	const { status, document } = await file("Broken.xlsx", types.xlsx);
	assert.equal(status, 201);
	assert.deepEqual(
		(await extractions(document)).map(({ status, pages }) => ({
			status,
			pages,
		})),
		[{ status: "unavailable", pages: [] }],
	);
	sent.length = 0;
	await sweep();
	assert.ok(!sent.some(({ name }) => name === "Broken.xlsx"));
});

test("a failed conversion leaves the file unread for the next sweep without failing filing", async () => {
	answers.set("Flaky.pdf", new Error("Example outage"));
	const { status, document } = await file("Flaky.pdf", types.pdf);
	assert.equal(status, 201);
	assert.deepEqual(await extractions(document), []);
	const [later] = await insertFiles("2020-01-01", 1);
	assert.ok(later);
	await assert.rejects(sweep(), /Example outage/);
	assert.deepEqual(
		(await extractions(later)).map(({ status }) => status),
		["produced"],
	);
	answers.delete("Flaky.pdf");
	await sweep();
	assert.deepEqual(
		(await extractions(document)).map(({ status }) => status),
		["produced"],
	);
});

test("a filed document whose stored bytes are gone is stored unreadable", async () => {
	const [missing] = await insertFiles("2020-01-01", 1);
	assert.ok(missing);
	const {
		rows: [row],
	} = await db.query<{ r2_key: string }>(
		"select r2_key from document where id = $1",
		[missing],
	);
	assert.ok(row && stored.delete(row.r2_key));
	await sweep();
	assert.deepEqual(sent, []);
	assert.deepEqual(
		(await extractions(missing)).map(({ status, pages }) => ({
			status,
			pages,
		})),
		[{ status: "unavailable", pages: [] }],
	);
});

test("the sweep reads ten unread current files a tick, newest first, and skips read, replaced or oversized files", async () => {
	await sweep();
	sent.length = 0;
	const unread = await insertFiles("2030-01-01", 12);
	const [read, replaced] = await insertFiles("2031-01-01", 2);
	const [oversized] = await insertFiles("2031-01-01", 1, 20_000_001);
	assert.ok(read && replaced && oversized);
	await db.query(`begin; set local engine.job = 'old_system';
		insert into document_extraction (document_id, deal_id, extracted_at, method, extractor_version, text_format_version, status, pages)
		values ('${read}', '${deal}', now(), 'pdf_text', 'v1', 'page-text.v1', 'produced', array['Read before']);
		insert into document (deal_id, name, r2_bucket, r2_key, content_type, sha256, bytes, kind, version, supersedes_id)
		select deal_id, name, r2_bucket, r2_key || '-2', 'image/png', repeat('c', 64), bytes, kind, 2, id
		from document where id = '${replaced}';
		commit;`);
	await sweep();
	assert.equal(sent.length, 10);
	await sweep();
	assert.equal(sent.length, 12);
	const { rows } = await db.query<{ id: string; extractions: number }>(
		`select d.id, count(e.id)::int as extractions from document d
		left join document_extraction e on e.document_id = d.id
		where d.id = any($1::uuid[]) group by d.id`,
		[[...unread, read, replaced, oversized]],
	);
	const counts = new Map(rows.map(({ id, extractions }) => [id, extractions]));
	assert.deepEqual(
		unread.map((id) => counts.get(id)),
		unread.map(() => 1),
	);
	assert.deepEqual(
		[read, replaced, oversized].map((id) => counts.get(id)),
		[1, 0, 0],
	);
	const firstNames = new Set(
		(
			await db.query<{ name: string }>(
				`select d.name from document d join document_extraction e on e.document_id = d.id
				where d.id = any($1::uuid[]) order by e.extracted_at, e.id limit 10`,
				[unread],
			)
		).rows.map(({ name }) => name),
	);
	assert.ok(
		!firstNames.has("Backlog 0.docx") && !firstNames.has("Backlog 1.docx"),
	);
});

test("a PDF the Engine has read stays pending for the Mac's lease review", async () => {
	const { document } = await file("Lease review.pdf", types.pdf);
	assert.equal((await extractions(document))[0]?.status, "produced");
	const response = await request(
		{ job: "mail_capture", for_user: "alex" },
		"document-extractions/pending",
		{},
	);
	const pending: { documents: { document_id: string }[] } =
		await response.json();
	assert.ok(
		pending.documents.some(({ document_id }) => document_id === document),
	);
	const candidate = await request(
		partner,
		`deals/${deal}/documents/${document}/lease-candidate`,
		{},
	);
	assert.equal(candidate.status, 404);
});

test("attachments a mail job files to a deal are read too", async () => {
	const activity = randomUUID();
	const message_id = `${activity}@example.test`;
	await db.query(`begin; set local engine.job = 'old_system';
		insert into activity (id, kind, happened_at) values ('${activity}', 'email', now());
		insert into email (activity_id, message_id, sender, subject, body)
		values ('${activity}', '${message_id}', 'sender@example.test', 'Example', 'Example body');
		insert into activity_about (activity_id, deal_id) values ('${activity}', '${deal}');
		insert into email_mailbox (activity_id, user_id) values ('${activity}', '00000000-0000-4000-8000-000000000001');
		commit;`);
	const mailed = put("%PDF-1.7 Mailed", types.pdf);
	const named = put("%PDF-1.7 Named", types.pdf);
	for (const body of [
		{
			name: "Mailed.pdf",
			sha256: mailed.sha256,
			bytes: mailed.bytes,
			message_id,
			attachment_key: "example-attachment",
		},
		{ name: "Named.pdf", sha256: named.sha256, deal_id: deal },
	]) {
		const waits: Promise<unknown>[] = [];
		const response = await request(
			{ job: "mail_capture", for_user: "alex" },
			"attachments",
			{
				method: "POST",
				body: JSON.stringify({
					idempotency_key: randomUUID(),
					kind: "other",
					...body,
				}),
			},
			bindings,
			{
				waitUntil: (work: Promise<unknown>) => waits.push(work),
				passThroughOnException: () => undefined,
				props: {},
			},
		);
		assert.equal(response.status, 201);
		await Promise.all(waits);
	}
	assert.deepEqual(sent.map(({ name }) => name).sort(), [
		"Mailed.pdf",
		"Named.pdf",
	]);
});
