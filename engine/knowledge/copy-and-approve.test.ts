import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import {
	approveKnowledgeBatch,
	type BatchApprovalManifest,
	canonicalRevisionSha256,
} from "../../scripts/approve-knowledge-batch.ts";
import { readSchema } from "../test-copy.ts";
import {
	cleanup,
	connectionString,
	db,
	foreignMail,
	mail,
	other,
	owner,
	setup,
} from "../test-doc-mcp.ts";

const topic = "deal_follow_up";
const program = "Example Program";
const oldDate = "2026-02-01";
const copy = await readSchema("copy-knowledge.sql");
const guidance = {
	kind: "doctrine",
	visibility: "shared",
	title: "Example guidance",
	notes: "Example notes",
};
const inventoryEntry = (source_key: string, ...destinations: object[]) => ({
	source_key,
	source_locator: `Example manual ${source_key}`,
	source_record: { original: source_key },
	disposition: "copied",
	destinations,
});

type CopyTarget = {
	child_key: string;
	item_id: string;
	disposition: string;
	copied: boolean;
};

async function copyInventory(inventory: object[]): Promise<CopyTarget[]> {
	await db.query("truncate pg_temp.knowledge_inventory_input");
	await db.query("insert into pg_temp.knowledge_inventory_input values ($1)", [
		JSON.stringify(inventory),
	]);
	try {
		const results = await db.query<CopyTarget>(copy);
		assert.ok(Array.isArray(results));
		return results.at(-2)?.rows ?? [];
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
}

test("offline copy loads ontology, ordered supersessions and recipient-scoped evidence without replay writes", async (t) => {
	t.after(cleanup);
	await setup();
	const templateHash = "0".repeat(64);
	await db.query(`
		begin; set local engine.job = 'old_system';
		insert into email_template (key, name) values ('example_email', 'Example email');
		insert into company_document_template (key, name, file_name, format, role, r2_key, sha256, bytes)
		values ('example_document', 'Example document', 'example.docx', 'docx', 'loi',
			'company-templates/${templateHash}', '${templateHash}', 1);
		commit;
		create temporary table knowledge_inventory_input (document jsonb not null);
		create temporary table knowledge_ontology_input (document jsonb not null);
	`);
	const ontology = {
		concepts: [
			{
				slug: "example_terms",
				label: "Example Terms",
				definition: "Example definition",
				kind: "term",
			},
		],
		synonyms: [{ alias: "example term", concept: "example_terms" }],
		template_links: [
			{
				concept: "example_terms",
				email_template_key: "example_email",
				enforcement: "mandatory_template",
			},
			{
				concept: "example_terms",
				document_template_key: "example_document",
				enforcement: "advisory",
			},
		],
	};
	await db.query("insert into pg_temp.knowledge_ontology_input values ($1)", [
		JSON.stringify(ontology),
	]);
	const [original] = await copyInventory([
		inventoryEntry("original", { ...guidance, child_key: "original" }),
	]);
	assert.ok(original?.copied);

	const inventory = [
		inventoryEntry("a-newest", {
			...guidance,
			kind: "lesson",
			child_key: "newest",
			sources: [{ activity_id: mail }],
			observed_on: oldDate,
			supersedes: [{ source_key: "z-split", child_key: "middle" }],
		}),
		inventoryEntry(
			"z-split",
			{
				...guidance,
				kind: "company_rule",
				child_key: "middle",
				title: "Example scoped rule",
				gate_on: ["email_draft", "advisory"],
				scopes: [{ phase: "pending", concept: "example_terms" }],
				concept_links: [
					{ concept: "example_terms", enforcement: "mandatory_read" },
				],
				topics: [topic],
				supersedes: [{ source_key: "original", child_key: "original" }],
			},
			{ ...guidance, child_key: "peer", supersedes: [original.item_id] },
		),
	];
	const report = await copyInventory(inventory);
	assert.equal(report.length, 3);
	assert.ok(
		report.every(
			({ disposition, copied }) => disposition === "copied" && copied,
		),
	);
	const [newest, middle, peer] = report;
	assert.ok(newest && middle && peer);
	assert.equal(newest.child_key, "newest");
	assert.equal(middle.child_key, "middle");
	assert.equal(peer.child_key, "peer");
	assert.deepEqual(
		(
			await db.query(
				`select c.slug, c.label, c.definition, c.kind, s.alias
		from knowledge_concept c join knowledge_concept_synonym s on s.concept = c.slug
		where c.slug = 'example_terms'`,
			)
		).rows,
		[{ ...ontology.concepts[0], alias: "example term" }],
	);
	assert.deepEqual(
		(
			await db.query(
				`select coalesce(knowledge_item_id::text, email_template_key, document_template_key) as target, enforcement
		from knowledge_concept_link where concept = 'example_terms' order by knowledge_item_id nulls last, target`,
			)
		).rows,
		[
			{ target: middle.item_id, enforcement: "mandatory_read" },
			{ target: "example_document", enforcement: "advisory" },
			{ target: "example_email", enforcement: "mandatory_template" },
		],
	);
	assert.deepEqual(
		(
			await db.query(
				`select r.gate_on, s.phase, s.concept from knowledge_revision r
		join knowledge_scope s using (item_id, version) where item_id = $1`,
				[middle.item_id],
			)
		).rows,
		[
			{
				gate_on: ["email_draft", "advisory"],
				phase: "pending",
				concept: "example_terms",
			},
		],
	);
	assert.deepEqual(
		(
			await db.query(
				`select locator, activity_id, observed_on::text from knowledge_source where item_id = $1`,
				[newest.item_id],
			)
		).rows,
		[{ locator: null, activity_id: mail, observed_on: oldDate }],
	);
	const history = [
		{ evidence: [{ kind: "knowledge", id: newest.item_id, version: 1 }] },
	];
	for (const [viewer, visible] of [
		[owner, history],
		[other, []],
	] satisfies [string, object[]][]) {
		const result = await db.query(
			"select doc_share_visible_turns($1, $2) as history",
			[JSON.stringify(history), viewer],
		);
		assert.deepEqual(result.rows[0]?.history, visible);
	}
	const edges = (
		await db.query<{ item_id: string; supersedes_item_id: string }>(
			`select record ->> 'item_id' as item_id, record ->> 'supersedes_item_id' as supersedes_item_id
		from change where table_name = 'knowledge_supersession' and action = 'insert' order by id`,
		)
	).rows;
	assert.deepEqual(
		edges.slice(0, 2).sort((a, b) => a.item_id.localeCompare(b.item_id)),
		[
			{ item_id: middle.item_id, supersedes_item_id: original.item_id },
			{ item_id: peer.item_id, supersedes_item_id: original.item_id },
		].sort((a, b) => a.item_id.localeCompare(b.item_id)),
	);
	assert.deepEqual(edges.slice(2), [
		{ item_id: newest.item_id, supersedes_item_id: middle.item_id },
	]);

	const copiedRows = async () => {
		const tables = [
			"knowledge_concept",
			"knowledge_concept_synonym",
			"knowledge_concept_link",
			"knowledge_item",
			"knowledge_revision",
			"knowledge_source",
			"knowledge_scope",
			"knowledge_revision_topic",
			"knowledge_supersession",
			"knowledge_import_reconciliation",
		];
		const snapshot = [];
		for (const table of tables) {
			const { rows } = await db.query(
				`select xmin::text, to_jsonb(saved) as row from ${table} saved order by to_jsonb(saved)::text`,
			);
			snapshot.push(rows);
		}
		return snapshot;
	};
	const beforeReplay = await copiedRows();
	assert.deepEqual(
		await copyInventory(inventory),
		report.map((entry) => ({ ...entry, copied: false })),
	);
	assert.deepEqual(await copiedRows(), beforeReplay);
	for (const key of ["source_record", "source_locator", "destinations"]) {
		const changed = {
			...inventory[0],
			[key]: key === "destinations" ? [] : "Changed example",
		};
		await assert.rejects(copyInventory([changed, ...inventory.slice(1)]), {
			code: "23514",
			message: "Source content changed under a copied knowledge key",
		});
		assert.deepEqual(await copiedRows(), beforeReplay);
	}
	await assert.rejects(
		copyInventory([
			inventoryEntry("cycle-a", {
				...guidance,
				child_key: "a",
				supersedes: [{ source_key: "cycle-b", child_key: "b" }],
			}),
			inventoryEntry("cycle-b", {
				...guidance,
				child_key: "b",
				supersedes: [{ source_key: "cycle-a", child_key: "a" }],
			}),
		]),
		{ code: "23514", constraint: "knowledge_supersession_acyclic" },
	);
	assert.deepEqual(await copiedRows(), beforeReplay);

	await db.query(`update pg_temp.knowledge_ontology_input set document =
		jsonb_set(jsonb_set(document, '{concepts,0,definition}', '"Updated definition"'),
			'{template_links,1,enforcement}', '"mandatory_template"')`);
	await copyInventory(inventory);
	assert.deepEqual(
		(
			await db.query(
				`select c.definition, l.enforcement from knowledge_concept c
		join knowledge_concept_link l on l.concept = c.slug where l.document_template_key = 'example_document'`,
			)
		).rows,
		[{ definition: "Updated definition", enforcement: "mandatory_template" }],
	);
});

test("partner approval preflights every digest, refuses evidence only one partner can open, stamps each decision and replays through the CLI", async (t) => {
	t.after(cleanup);
	await setup();
	const rule = randomUUID();
	const lender = randomUUID();
	const lesson = randomUUID();
	const vendor = randomUUID();
	await db.query(`
		begin; set local engine.job = 'old_system';
		insert into role (slug, label) values ('vendor', 'Vendor') on conflict do nothing;
		insert into party (id, kind, name) values ('${vendor}', 'company', 'Example Lender');
		insert into party_role (party_id, role) values ('${vendor}', 'vendor');
		insert into vendor_loan_program (party_id, loan_program) values ('${vendor}', '${program}');
		with person as (insert into party (kind, name) values ('person', 'Example Staff') returning id)
		insert into app_user (id, slug) select id, 'example_staff' from person;
		select set_config('engine.user_id', '${owner}', true), set_config('engine.job', '', true);
		insert into knowledge_item (id, kind) values
			('${rule}', 'company_rule'), ('${lender}', 'lender_term'), ('${lesson}', 'lesson');
		insert into knowledge_revision (item_id, title, notes, gate_on) values
			('${rule}', 'Example rule', 'Example notes', '{advisory}'),
			('${lesson}', 'Example lesson', 'Example notes', '{}');
		insert into knowledge_revision (item_id, title, measure, unit, amount, vendor_party_id, loan_program)
		values ('${lender}', 'Example loan', 'loan_amount', 'usd', 250000.01, '${vendor}', '${program}');
		insert into knowledge_scope (item_id, version, phase) values ('${rule}', 1, 'pending');
		insert into knowledge_source (item_id, version, activity_id, observed_on)
		values ('${rule}', 1, '${foreignMail}', '${oldDate}');
		insert into knowledge_source (item_id, version, locator, observed_on)
		values ('${lender}', 1, 'Example rate sheet', '${oldDate}');
		insert into knowledge_revision_topic (item_id, version, topic)
		values ('${rule}', 1, '${topic}'), ('${lender}', 1, '${topic}');
		select decide_knowledge_revision('${lender}', 1, 'draft', 'proposed');
		commit;
	`);
	const {
		rows: [partner],
	} = await db.query<{ slug: string }>(
		"select slug from app_user where id = $1",
		[owner],
	);
	assert.ok(partner);
	const items = [];
	for (const item_id of [rule, lender, lesson]) {
		const expected_sha256 = await canonicalRevisionSha256(db, item_id, 1);
		assert.ok(expected_sha256);
		assert.match(expected_sha256, /^[0-9a-f]{64}$/);
		items.push({ item_id, version: 1, expected_sha256 });
	}
	const manifest: BatchApprovalManifest = {
		approving_partner: partner.slug,
		effective_on: oldDate,
		last_checked_on: oldDate,
		items,
	};
	const revisions = async () =>
		(
			await db.query(
				`select item_id, xmin::text, status, approved_by_user_id, changed_by_user_id, changed_by_job
		from knowledge_revision where item_id = any($1::uuid[]) order by item_id`,
				[[rule, lender, lesson]],
			)
		).rows;
	const receipts = async () =>
		(
			await db.query(
				`select *, xmin::text from save_receipt where verb = 'batch-decide-knowledge-revision'
		order by knowledge_item_id`,
			)
		).rows;
	const before = await revisions();
	const wrongDigest = "0".repeat(64);
	const corrupted = items.map((item) =>
		item.item_id === lender ? { ...item, expected_sha256: wrongDigest } : item,
	);
	await assert.rejects(
		approveKnowledgeBatch(connectionString, { ...manifest, items: corrupted }),
		{
			message: `Knowledge SHA-256 mismatch (item_id=${lender}, version=1, expected_sha256=${wrongDigest}, actual_sha256=${items[1]?.expected_sha256})`,
		},
	);
	for (const approving_partner of ["example_staff", "old_system"]) {
		await assert.rejects(
			approveKnowledgeBatch(connectionString, {
				...manifest,
				approving_partner,
			}),
			{
				message: "Approving user is not an account partner",
			},
		);
	}
	await assert.rejects(
		approveKnowledgeBatch(connectionString, {
			...manifest,
			last_checked_on: "2026-02-30",
		}),
		{ name: "ZodError" },
	);
	const jobManifest = { ...manifest, job: "old_system" };
	await assert.rejects(approveKnowledgeBatch(connectionString, jobManifest), {
		name: "ZodError",
	});
	assert.deepEqual(await revisions(), before);
	assert.deepEqual(await receipts(), []);

	await assert.rejects(approveKnowledgeBatch(connectionString, manifest), {
		code: "23514",
		constraint: "knowledge_shared_evidence",
	});
	assert.deepEqual(await revisions(), before);
	assert.deepEqual(await receipts(), []);
	await db.query(`
		begin; set local engine.job = 'old_system';
		insert into email_mailbox (activity_id, user_id) values ('${foreignMail}', '${owner}');
		commit;
	`);

	const inheritedJob = new URL(connectionString);
	inheritedJob.searchParams.set("options", "-c engine.job=old_system");
	assert.deepEqual(await approveKnowledgeBatch(inheritedJob.href, manifest), {
		decided: 3,
		already_decided: 0,
		approver: owner,
	});
	const decided = await revisions();
	assert.deepEqual(
		decided.map(({ xmin: _xmin, ...row }) => row),
		[rule, lender, lesson].sort().map((item_id) => ({
			item_id,
			status: item_id === lesson ? "reference" : "approved",
			approved_by_user_id: item_id === lesson ? null : owner,
			changed_by_user_id: owner,
			changed_by_job: null,
		})),
	);
	const saved = await receipts();
	assert.deepEqual(
		saved.map((row) => [
			row.knowledge_item_id,
			row.knowledge_user_id,
			row.answer.status,
		]),
		[rule, lender, lesson]
			.sort()
			.map((id) => [id, owner, id === lesson ? "reference" : "approved"]),
	);
	const run = promisify(execFile);
	await using folder = await mkdtempDisposable(
		join(tmpdir(), "knowledge-approval-"),
	);
	const file = join(folder.path, "manifest.json");
	await writeFile(file, JSON.stringify(manifest));
	const { stdout } = await run(
		process.execPath,
		["scripts/approve-knowledge-batch.ts", file],
		{
			env: { ...process.env, DATABASE_URL: connectionString },
		},
	);
	assert.deepEqual(JSON.parse(stdout), {
		decided: 0,
		already_decided: 3,
		approver: owner,
	});
	assert.deepEqual(await revisions(), decided);
	assert.deepEqual(await receipts(), saved);
});
