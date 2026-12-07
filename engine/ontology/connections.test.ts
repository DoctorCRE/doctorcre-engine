import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { afterEach, beforeEach, test } from "node:test";
import { URL } from "node:url";
import { doorTest } from "../test-door.ts";
import worker from "../worker.ts";

let fixture: ReturnType<typeof doorTest>;
let db: ReturnType<typeof doorTest>["db"];
const partners = [{ user: "joe" }, { user: "dell" }] as const;
const original = "open-deals-1";
const door = "ontology/connections";
const ownerLink = "foreign_key:next.deal:deal_owner_user_id_fkey";
const partnerId = "eeeeeeee-1547-4000-8000-000000000001";
type Relationship = Record<string, unknown> & { key: string; revision: number };
type Inventory = { release: string; relationships: Relationship[] };

beforeEach(async () => {
	fixture = doorTest();
	await fixture.setup();
	db = fixture.db;
	const migration = new URL(
		"../../schema/add-ontology-connections.sql",
		import.meta.url,
	);
	if (existsSync(migration)) await db.query(await readFile(migration, "utf8"));
	await db.query(`
		begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${partnerId}', 'person', 'Example Partner One'),
			('eeeeeeee-1547-4000-8000-000000000002', 'person', 'Example Partner Two');
		insert into app_user (id, slug, is_account_partner) values
			('${partnerId}', 'joe', true), ('eeeeeeee-1547-4000-8000-000000000002', 'dell', true);
		commit;
	`);
});
afterEach(() => fixture.cleanup());

const path = (release?: string) =>
	`${door}${release === undefined ? "" : `?release=${encodeURIComponent(release)}`}`;

async function inventory(partner: { user: string }, release?: string) {
	const [status, body] = await fixture.save(partner, path(release), {}, "GET");
	assert.equal(
		status,
		200,
		"The signed-in connection inventory must be available",
	);
	assert.equal(typeof body.release, "string");
	assert.ok(Array.isArray(body.relationships));
	return body as Inventory;
}

async function expectedRelationships(release: string) {
	const { rows } = await db.query<Relationship>(
		`
		select r.key, r.version as revision, v.label, v.definition, v.status,
			r.source_key, r.target_key, r.direction, r.minimum, r.maximum, r.selector,
			r.rule_key, r.owning_object, r.enforcement_object, r.binding, r.read_key,
			(select jsonb_agg(jsonb_build_object('kind', s.source_kind, 'reference', s.reference)
				order by s.source_kind collate "C", s.reference collate "C")
				from ontology_source s where (s.kind, s.key, s.version) = (r.kind, r.key, r.version)) as sources,
			(select jsonb_build_object('key', rule.key, 'revision', rule.version,
				'definition', rv.definition, 'owning_object', rule.owning_object,
				'enforcement_object', rule.enforcement_object, 'binding', rule.binding)
				from ontology_release_revision rm
				join ontology_rule rule using (kind, key, version)
				join ontology_revision rv using (kind, key, version)
				where rm.release_key = m.release_key and rule.key = r.rule_key) as required_condition
		from ontology_release_revision m
		join ontology_relationship r using (kind, key, version)
		join ontology_revision v using (kind, key, version)
		where m.release_key = $1
		order by r.key collate "C", r.version
	`,
		[release],
	);
	return rows;
}

function assertRows(actual: Relationship[], expected: Relationship[]) {
	assert.deepEqual(
		actual.map((row, index) =>
			Object.fromEntries(
				Object.entries(expected[index] ?? {}).map(([key, value]) => [
					key,
					value === null ? (row[key] ?? null) : row[key],
				]),
			),
		),
		expected,
	);
}

async function editCatalog(run: () => Promise<void>) {
	await db.query(
		`begin; set local engine.job = ''; set local engine.user_id = '${partnerId}'`,
	);
	try {
		await run();
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
}

async function addRelationship(
	key: string,
	version: number,
	status: "draft" | "proposed" | "approved" = "approved",
) {
	await db.query(
		"insert into ontology_item (kind, key) values ('relationship', $1) on conflict do nothing",
		[key],
	);
	await db.query(
		`
		insert into ontology_revision (kind, key, version, label, definition, effective_on, reason)
		values ('relationship', $1, $2, 'Example connection', 'Example connection definition.',
			'2026-11-28', 'Example fixture revision');
	`,
		[key, version],
	);
	await db.query(
		`
		insert into ontology_relationship (key, version, source_key, target_key, direction,
			minimum, maximum, selector, rule_key, owning_object, enforcement_object, binding, read_key)
		select $1, $2, source_key, target_key, direction, minimum, maximum, selector,
			rule_key, owning_object, enforcement_object, binding, read_key
		from ontology_relationship where key = $3 and version = 1
	`,
		[key, version, ownerLink],
	);
	await db.query(
		`
		insert into ontology_source (kind, key, version, source_kind, reference)
		values ('relationship', $1, $2, 'decision', 'https://example.test/connections/fixture')
	`,
		[key, version],
	);
	if (status !== "draft") {
		await db.query(
			"update ontology_revision set status = 'proposed' where kind = 'relationship' and key = $1 and version = $2",
			[key, version],
		);
	}
	if (status === "approved") {
		await db.query(
			"update ontology_revision set status = 'approved' where kind = 'relationship' and key = $1 and version = $2",
			[key, version],
		);
	}
}

async function releaseWith(
	release: string,
	replacements: string[] = [],
	additions: string[] = [],
) {
	await db.query(
		"insert into ontology_release (key, effective_on) values ($1, '2026-11-28')",
		[release],
	);
	await db.query(
		`
		insert into ontology_release_revision (release_key, kind, key, version)
		select $1, kind, key, case when kind = 'relationship' and key = any($2) then 2 else version end
		from ontology_release_revision where release_key = $3
	`,
		[release, replacements, original],
	);
	for (const key of additions) {
		await db.query(
			`insert into ontology_release_revision (release_key, kind, key, version)
			values ($1, 'relationship', $2, 1)`,
			[release, key],
		);
	}
}

async function activate(release: string) {
	await editCatalog(async () => {
		await db.query("update ontology_release set active = false where active");
		await db.query("update ontology_release set active = true where key = $1", [
			release,
		]);
	});
}

async function withSuccessor(release: string, run: () => Promise<void>) {
	await editCatalog(async () => {
		await addRelationship(ownerLink, 2, "draft");
		await db.query(
			"update ontology_relationship set minimum = 0 where key = $1 and version = 2",
			[ownerLink],
		);
		await db.query(
			"update ontology_revision set status = 'proposed' where kind = 'relationship' and key = $1 and version = 2",
			[ownerLink],
		);
		await db.query(
			"update ontology_revision set status = 'approved' where kind = 'relationship' and key = $1 and version = 2",
			[ownerLink],
		);
		await releaseWith(release, [ownerLink]);
	});
	try {
		await activate(release);
		await run();
	} finally {
		await activate(original);
	}
}

test("each partner opens every seeded relationship once in stable key order", async () => {
	const expected = await expectedRelationships(original);
	assert.ok(expected.length > 0);
	for (const partner of partners) {
		const current = await inventory(partner);
		assert.equal(current.release, original);
		assert.deepEqual(
			current.relationships.map(({ key, revision }) => ({ key, revision })),
			expected.map(({ key, revision }) => ({ key, revision })),
		);
		assert.equal(
			new Set(current.relationships.map(({ key }) => key)).size,
			expected.length,
		);
		assert.deepEqual(await inventory(partner), current);
		assert.deepEqual(await inventory(partner, original), current);
	}
});

test("relationship details preserve published metadata and publication-scoped conditions", async () => {
	const release = "example-details";
	const stored = "example-recorded-connection";
	const selected = "example-selected-connection";
	const ruleKey = "example-required-condition";
	await editCatalog(async () => {
		await db.query(
			"insert into ontology_item (kind, key) values ('rule', $1)",
			[ruleKey],
		);
		for (const version of [1, 2]) {
			await db.query(
				`
				insert into ontology_revision (kind, key, version, label, definition, effective_on, reason)
				values ('rule', $1, $2, 'Example condition', $3, '2026-11-28', 'Example condition change');
			`,
				[ruleKey, version, `Example required condition ${version}.`],
			);
			await db.query(
				`insert into ontology_rule (key, version, owning_object, enforcement_object, binding)
				values ($1, $2, 'next.deal', 'deal_owner_user_id_fkey', $3)`,
				[
					ruleKey,
					version,
					{ required_condition: `Example condition ${version}` },
				],
			);
			await db.query(
				`insert into ontology_source (kind, key, version, source_kind, reference)
				values ('rule', $1, $2, 'decision', 'https://example.test/condition')`,
				[ruleKey, version],
			);
			await db.query(
				"update ontology_revision set status = 'proposed' where kind = 'rule' and key = $1 and version = $2",
				[ruleKey, version],
			);
			await db.query(
				"update ontology_revision set status = 'approved' where kind = 'rule' and key = $1 and version = $2",
				[ruleKey, version],
			);
		}
		for (const key of [stored, selected])
			await addRelationship(key, 1, "draft");
		await db.query(
			`update ontology_relationship set rule_key = $2,
			binding = binding || $3::jsonb where key = $1`,
			[
				stored,
				ruleKey,
				{
					capture_source: "Example partner entry",
					provenance: {
						reference: "https://example.test/capture",
						revision: "example-1",
					},
				},
			],
		);
		await db.query(
			`update ontology_relationship set source_key = 'app_user', target_key = 'deal',
			direction = 'reverse', minimum = 0, maximum = null, selector = '{"surface":"home"}',
			owning_object = null, enforcement_object = null, binding = null, read_key = 'open_deals.v1'
			where key = $1`,
			[selected],
		);
		await db.query(
			`insert into ontology_source (kind, key, version, source_kind, reference)
			values ('relationship', $1, 1, 'read', 'open_deals.v1')`,
			[selected],
		);
		await db.query(
			"update ontology_revision set status = 'proposed' where kind = 'relationship' and key = any($1)",
			[[stored, selected]],
		);
		await db.query(
			"update ontology_revision set status = 'approved' where kind = 'relationship' and key = any($1)",
			[[stored, selected]],
		);
		await releaseWith(release, [], [stored, selected]);
		await db.query(
			`insert into ontology_release_revision (release_key, kind, key, version)
			values ($1, 'rule', $2, 1)`,
			[release, ruleKey],
		);
	});
	try {
		await activate(release);
		const expected = await expectedRelationships(release);
		for (const partner of partners) {
			const current = await inventory(partner);
			assert.equal(current.release, release);
			assertRows(current.relationships, expected);
			assert.deepEqual(
				current.relationships.find(({ key }) => key === stored)
					?.required_condition,
				expected.find(({ key }) => key === stored)?.required_condition,
			);
			const seeded = await inventory(partner, original);
			assertRows(seeded.relationships, await expectedRelationships(original));
			for (const row of seeded.relationships) {
				assert.equal(
					row.capture_source ?? null,
					null,
					"Do not infer an unrecorded capture source",
				);
				assert.equal(
					row.required_condition ?? null,
					null,
					"Do not invent a phase requirement from a foreign key",
				);
			}
		}
	} finally {
		await activate(original);
	}
});

test("a changed active relationship never replaces the exact original release", async () => {
	const before = await expectedRelationships(original);
	await withSuccessor("example-successor", async () => {
		for (const partner of partners) {
			for (const release of [undefined, original, undefined, original]) {
				const current = await inventory(partner, release);
				assert.equal(current.release, release ?? "example-successor");
				const row = current.relationships.find(({ key }) => key === ownerLink);
				assert.ok(row);
				assert.deepEqual(
					[row.revision, row.minimum],
					release ? [1, 1] : [2, 0],
				);
				if (release) assertRows(current.relationships, before);
				else
					assertRows(
						current.relationships,
						await expectedRelationships("example-successor"),
					);
			}
		}
	});
});

test("only published exact releases open and missing releases never select current", async () => {
	await editCatalog(async () => {
		await releaseWith("example-never-published");
		await releaseWith("example-inactive-publication");
	});
	await activate("example-inactive-publication");
	await activate(original);
	for (const partner of partners) {
		assert.equal((await inventory(partner)).release, original);
		const inactive = await inventory(partner, "example-inactive-publication");
		assert.equal(inactive.release, "example-inactive-publication");
		assertRows(
			inactive.relationships,
			await expectedRelationships("example-inactive-publication"),
		);
		for (const key of ["example-never-published", "example-unknown-release"]) {
			const [status, body] = await fixture.save(partner, path(key), {}, "GET");
			assert.ok(status === 404 || status === 503, `No inventory for ${key}`);
			assert.equal(body.relationships, undefined);
			assert.equal(body.release, undefined);
		}
		assert.equal((await inventory(partner)).release, original);
	}
});

test("draft proposed and approved unpublished revisions stay outside inventories", async () => {
	await editCatalog(async () => {
		for (const status of ["draft", "proposed", "approved"] as const) {
			await addRelationship(`example-unpublished-${status}`, 1, status);
		}
		await addRelationship(ownerLink, 2);
		await addRelationship(ownerLink, 3, "draft");
	});
	const expected = await expectedRelationships(original);
	for (const partner of partners) {
		for (const release of [undefined, original]) {
			const current = await inventory(partner, release);
			assertRows(current.relationships, expected);
			assert.equal(
				current.relationships.some(({ key }) =>
					key.startsWith("example-unpublished-"),
				),
				false,
			);
			assert.equal(
				current.relationships.find(({ key }) => key === ownerLink)?.revision,
				1,
			);
		}
	}
});

test("default and exact database inventories open for both partners and refuse anonymous callers", async () => {
	const expected = await expectedRelationships(original);
	for (const release of [undefined, original]) {
		for (const partner of partners) {
			const current = await inventory(partner, release);
			assert.equal(current.release, original);
			assertRows(current.relationships, expected);
		}
		const response = await worker.request(
			`https://engine.example.test/api/engine/${path(release)}`,
			{ method: "GET" },
			{ DATABASE: { connectionString: fixture.readerUrl } },
		);
		assert.equal(response.status, 401);
		const body = await response.json();
		assert.ok(body && typeof body === "object");
		assert.equal("relationships" in body, false);
		assert.equal("release" in body, false);
	}
});
