import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { z } from "zod";
import {
	approveKnowledgeBatch,
	canonicalRevisionSha256,
} from "../../scripts/approve-knowledge-batch.ts";
import { loadCampaignBook } from "../../scripts/load-campaign-book.ts";
import { loadMarketingKnowledge } from "../../scripts/load-marketing-knowledge.ts";
import { useFixturePartners } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";

const door = doorTest();
const { db } = door;
const fixturePath = (file: string) =>
	fileURLToPath(new URL(`fixtures/${file}`, import.meta.url));
const partnerA = "20940000-0000-4000-8000-000000000001";
const partnerB = "20940000-0000-4000-8000-000000000002";
const market = "20940000-0000-4000-8000-000000000003";
const fixtureRow = z.looseObject({ import_key: z.string(), title: z.string() });
const knowledgeFixture = z.tuple([fixtureRow, fixtureRow]);
const [claims, voice] = knowledgeFixture.parse(
	JSON.parse(await readFile(fixturePath("marketing-knowledge.json"), "utf8")),
);
const campaignManifestFile = fixturePath("campaign-book.json");

before(async () => {
	await door.setup();
	await useFixturePartners(db);
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${partnerA}', 'person', 'partner_a'),
			('${partnerB}', 'person', 'partner_b');
		insert into app_user (id, slug) values
			('${partnerA}', 'partner_a'), ('${partnerB}', 'partner_b');
		insert into market (id, name) values ('${market}', 'Example Metro');
		insert into practice_stage (slug, label) values ('example_planning', 'Example planning');
		commit;
	`);
});
after(door.cleanup);

async function knowledgeRead(user: string) {
	const response = await door.request(
		{ user },
		"/api/engine/knowledge?status=approved",
		{ method: "GET" },
	);
	assert.equal(response.status, 200);
	return z
		.object({
			revisions: z.array(
				z.object({
					item_id: z.uuid(),
					title: z.string(),
					private: z.boolean(),
				}),
			),
		})
		.parse(await response.json()).revisions;
}

test("imports draft marketing knowledge once and keeps approved personal voice private", async () => {
	const fixture = [claims, voice];
	const inserted = await loadMarketingKnowledge(db, fixture);
	assert.deepEqual(
		inserted.map(({ import_key }) => import_key),
		[claims.import_key, voice.import_key],
	);
	const written = await db.query(
		`select r.status, i.private_to_user_id, r.gate_on,
			array(select topic from knowledge_revision_topic where (item_id, version) = (r.item_id, r.version) order by topic) as topics,
			array(select locator from knowledge_source where (item_id, version) = (r.item_id, r.version) order by locator) as sources,
			(select count(*)::int from knowledge_scope where (item_id, version) = (r.item_id, r.version)) as scopes
		from knowledge_revision r join knowledge_item i on i.id = r.item_id
		where import_key = any($1) order by import_key`,
		[[claims.import_key, voice.import_key]],
	);
	assert.deepEqual(written.rows, [
		{
			status: "draft",
			private_to_user_id: null,
			gate_on: ["marketing_post"],
			topics: ["marketing_claims", "marketing_playbook"],
			sources: ["Example Dental exercise", "Example Metro sample worksheet"],
			scopes: 2,
		},
		{
			status: "draft",
			private_to_user_id: partnerA,
			gate_on: [],
			topics: ["marketing_voice"],
			sources: ["partner_a sample voice exercise"],
			scopes: 0,
		},
	]);

	const items = await Promise.all(
		inserted.map(async ({ item_id, version }) => {
			const expected_sha256 = await canonicalRevisionSha256(
				db,
				item_id,
				version,
			);
			assert.ok(expected_sha256);
			return { item_id, version, expected_sha256 };
		}),
	);
	assert.equal(
		(
			await approveKnowledgeBatch(door.connectionString, {
				approving_partner: "partner_a",
				effective_on: "2026-11-01",
				last_checked_on: "2026-11-01",
				items,
			})
		).decided,
		2,
	);

	const [shared, personal] = items.map(({ item_id }) => item_id);
	assert.deepEqual(
		(await knowledgeRead("partner_a")).filter(
			({ item_id }) => item_id === shared || item_id === personal,
		),
		[
			{ item_id: shared, title: claims.title, private: false },
			{ item_id: personal, title: voice.title, private: true },
		],
	);
	assert.deepEqual(
		(await knowledgeRead("partner_b")).filter(
			({ item_id }) => item_id === shared || item_id === personal,
		),
		[{ item_id: shared, title: claims.title, private: false }],
	);

	const countWrites = async () =>
		(await db.query("select count(*) from change")).rows[0]?.count;
	const beforeReplay = await countWrites();
	assert.deepEqual(await loadMarketingKnowledge(db, fixture), []);
	assert.equal(await countWrites(), beforeReplay);
});

test("refuses a changed import key and rolls back the rest of the manifest", async () => {
	const import_key = "marketing:tamper-check";
	const first = { ...claims, import_key };
	const [revision] = await loadMarketingKnowledge(db, [first]);
	assert.ok(revision);
	const amendment = "Use the figures on the example worksheet.";
	await db.query("begin");
	try {
		await db.query("select set_config('engine.user_id', $1, true)", [partnerA]);
		await db.query("set local role engine");
		await db.query(
			"update knowledge_revision set notes = $1 where item_id = $2",
			[amendment, revision.item_id],
		);
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}

	assert.deepEqual(await loadMarketingKnowledge(db, [first]), []);
	const nextKey = "marketing:rollback-check";
	for (const changed of [
		{ ...first, notes: amendment },
		{ ...first, sources: [{ locator: "Harbor City sample worksheet" }] },
		{ ...first, scope: [{ practice_type: "dental" }] },
	]) {
		await assert.rejects(
			loadMarketingKnowledge(db, [{ ...claims, import_key: nextKey }, changed]),
			/Marketing import key has different content/,
		);
	}
	assert.deepEqual(
		(
			await db.query(
				"select import_key, notes from knowledge_revision where import_key = any($1)",
				[[import_key, nextKey]],
			)
		).rows,
		[{ import_key, notes: amendment }],
	);
});

test("refuses a personal row without an owner and a shared row with one", async () => {
	for (const row of [
		{ ...claims, visibility: "personal" },
		{ ...claims, owner: "partner_a" },
		{ ...claims, kind: "playbook" },
	]) {
		await assert.rejects(loadMarketingKnowledge(db, [row]), z.ZodError);
	}
	await assert.rejects(
		loadMarketingKnowledge(db, [{ ...voice, owner: "example_non_partner" }]),
		/Unknown owner partner/,
	);
});

test("loads two unapproved Campaign Book templates backed by the uploaded bytes and replays without writes", async () => {
	const objects = new Map<
		string,
		{ bytes: Buffer; contentType: string; sha256: string }
	>();
	const put: Parameters<typeof loadCampaignBook>[1] = async (
		key,
		bytes,
		metadata,
	) => {
		assert.equal(objects.has(key), false);
		objects.set(key, { bytes, ...metadata });
	};
	assert.deepEqual(await loadCampaignBook(db, put, campaignManifestFile), [
		"Clause callout",
		"Editorial carousel",
	]);
	const templates = await db.query(
		`select t.name, t.format, t.is_approved, t.retired_on::text, d.id as document_id,
			d.r2_bucket, d.r2_key, d.content_type, d.sha256, d.bytes::int
		from design_template t join document d on d.id = t.document_id
		where t.name in ('Clause callout', 'Editorial carousel') order by t.name`,
	);
	assert.deepEqual(
		templates.rows.map(({ name, format, is_approved, retired_on }) => [
			name,
			format,
			is_approved,
			retired_on,
		]),
		[
			["Clause callout", "photo", false, null],
			["Editorial carousel", "document", false, "2027-11-01"],
		],
	);
	const files = new Map([
		["Clause callout", "clause-callout.html"],
		["Editorial carousel", "editorial-carousel.html"],
	]);
	for (const row of templates.rows) {
		const file = files.get(row.name);
		assert.ok(file);
		const expected = await readFile(fixturePath(file));
		assert.equal(row.r2_bucket, "post_media");
		assert.equal(row.bytes, expected.length);
		assert.equal(row.content_type, "text/html");
		assert.equal(
			row.sha256,
			createHash("sha256").update(expected).digest("hex"),
		);
		assert.deepEqual(objects.get(row.r2_key), {
			bytes: expected,
			contentType: "text/html",
			sha256: row.sha256,
		});
	}
	assert.equal(objects.size, 2);
	assert.deepEqual(await loadCampaignBook(db, put, campaignManifestFile), []);

	await using temp = await mkdtempDisposable(join(tmpdir(), "campaign-book-"));
	await writeFile(
		join(temp.path, "clause-callout.html"),
		"<p>Revised synthetic copy.</p>",
	);
	const manifest = join(temp.path, "manifest.json");
	await writeFile(
		manifest,
		JSON.stringify([
			{
				name: "Clause callout",
				format: "photo",
				file: "clause-callout.html",
				introduced_on: "2026-11-01",
			},
		]),
	);
	await assert.rejects(
		loadCampaignBook(db, put, manifest),
		/Campaign Book template has different content/,
	);
	assert.deepEqual(
		(
			await db.query(
				"select id from document where r2_key = any($1) order by id",
				[[...objects.keys()]],
			)
		).rows,
		templates.rows
			.map(({ document_id }) => ({ id: document_id }))
			.sort((a, b) => a.id.localeCompare(b.id)),
	);
});

test("refuses template retirement before introduction before trying to store a file", async () => {
	await using temp = await mkdtempDisposable(join(tmpdir(), "campaign-book-"));
	const path = join(temp.path, "manifest.json");
	await writeFile(
		path,
		JSON.stringify([
			{
				name: "Early retirement",
				format: "text",
				file: "unused.css",
				introduced_on: "2026-11-02",
				retired_on: "2026-11-01",
			},
		]),
	);
	await assert.rejects(
		loadCampaignBook(
			db,
			async () => {
				assert.fail("An invalid template must not be uploaded");
			},
			path,
		),
		/design_template_retired_after_introduced/,
	);
	assert.equal(
		(
			await db.query(
				"select 1 from design_template where name = 'Early retirement'",
			)
		).rowCount,
		0,
	);
});
