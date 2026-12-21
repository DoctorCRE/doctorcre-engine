import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { URL } from "node:url";
import { Hono } from "hono";
import type {
	DocExclusionRule,
	DocExclusionRules,
} from "../shared/doc-exclusion-rules.ts";
import { docExclusionRuleRoutes } from "./doc-exclusion-rules.ts";
import type { NextSaveEnv } from "./next-door.ts";
import type { PartnerSessionEnv } from "./partner-session.ts";
import { copyTest, readSchema } from "./test-copy.ts";
import { doorTest } from "./test-door.ts";

const { db, setup, cleanup, save, request, writerUrl } = doorTest();
const joe = randomUUID();
const dell = randomUUID();
const deal = randomUUID();
const callers = { joe: { user: "joe" }, dell: { user: "dell" } };
const path = "doc/exclusion-rules";

before(async () => {
	await setup();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${joe}', 'person', 'Alex Example'), ('${dell}', 'person', 'Blair Example');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Clinic', '${joe}');
		commit;`);
});
after(cleanup);

const create = (caller: { user: string }, body: object) =>
	save(caller, path, { idempotency_key: randomUUID(), ...body });
async function created(caller: { user: string }, body: object) {
	const [status, saved] = await create(caller, body);
	assert.equal(status, 200, JSON.stringify(saved));
	return (saved as { rule: DocExclusionRule }).rule;
}
async function list(caller: { user: string }) {
	const response = await request(caller, path, { method: "GET" });
	assert.equal(response.status, 200);
	return (await response.json()) as DocExclusionRules;
}

test("partners save, list and undo their own normalized exclusion rules", async () => {
	const body = {
		idempotency_key: randomUUID(),
		scope: "sender_email",
		match_value: " Casey@Vendor.Example.Test ",
	};
	const [status, saved] = await save(callers.joe, path, body);
	assert.equal(status, 200, JSON.stringify(saved));
	const { id, created_at, ...rule } = (saved as { rule: DocExclusionRule })
		.rule;
	assert.ok(created_at);
	assert.deepEqual(rule, {
		scope: "sender_email",
		match_value: "casey@vendor.example.test",
		label: "casey@vendor.example.test",
		reason: "Not mine",
		hit_count: 0,
		last_matched_at: null,
	});
	assert.deepEqual(await save(callers.joe, path, body), [
		200,
		{ ...saved, replayed: true },
	]);
	const again = await created(callers.joe, {
		scope: "sender_email",
		match_value: "casey@vendor.example.test",
		reason: "Handled by Blair",
	});
	assert.equal(again.id, id, "one active rule per value");

	const dealRule = await created(callers.joe, {
		scope: "deal",
		match_value: deal.toUpperCase(),
		label: "Ignored label",
	});
	assert.equal(dealRule.label, "Example Clinic");
	const kindRule = await created(callers.joe, {
		scope: "work_kind",
		match_value: "collector_failed",
	});
	assert.equal(kindRule.label, "Research feed problems");
	const domainRule = await created(callers.dell, {
		scope: "sender_domain",
		match_value: "@vendor.example.test",
	});
	assert.equal(domainRule.match_value, "vendor.example.test");

	const joeRules = await list(callers.joe);
	assert.equal(joeRules.can_undo, true);
	assert.deepEqual(
		joeRules.rules.map((row) => row.id),
		[kindRule.id, dealRule.id, id],
	);
	assert.deepEqual(
		(await list(callers.dell)).rules.map((row) => row.id),
		[domainRule.id],
	);

	const revoke = (caller: { user: string }, rule: string) =>
		save(caller, `${path}/${rule}/revoke`, { idempotency_key: randomUUID() });
	assert.equal((await revoke(callers.dell, id))[0], 404);
	assert.equal((await revoke(callers.joe, randomUUID()))[0], 404);
	assert.deepEqual(await revoke(callers.joe, id), [200, { ok: true, id }]);
	assert.deepEqual(await revoke(callers.joe, id), [200, { ok: true, id }]);
	assert.deepEqual(
		(await list(callers.joe)).rules.map((row) => row.id),
		[kindRule.id, dealRule.id],
	);
	const renewed = await created(callers.joe, {
		scope: "sender_email",
		match_value: "casey@vendor.example.test",
	});
	assert.notEqual(renewed.id, id, "undo ends the old rule");
});

test("rules refuse values outside their scope and deals that do not exist", async () => {
	for (const [scope, match_value] of [
		["sender_email", "not an address"],
		["sender_domain", "localhost"],
		["deal", randomUUID()],
		["deal", "Example Clinic"],
		["work_kind", "deal_note_added"],
		["work_kind", "weekly_call"],
	]) {
		const [status, refusal] = await create(callers.joe, { scope, match_value });
		assert.equal(status, 400, `${scope} ${match_value}`);
		assert.deepEqual(refusal.fields, ["match_value"]);
	}
	assert.equal(
		(await create(callers.joe, { scope: "phone", match_value: "x" }))[0],
		400,
	);
});

test("a read-only session lists rules without offering Undo", async () => {
	const viewer = new Hono<NextSaveEnv & PartnerSessionEnv>()
		.use("*", async (c, next) => {
			const actor = { slug: "joe", display: "Example" };
			c.set("partner", actor);
			c.set("stamp", { user: "joe" });
			c.set("partnerSession", {
				actor,
				id: "sample",
				appUserId: joe,
				csrfToken: "",
				googleAuthenticatedAt: new Date(),
				expiresAt: new Date(),
				lastSeenAt: null,
				readOnly: true,
			});
			await next();
		})
		.route("/", docExclusionRuleRoutes);
	const response = await viewer.request(
		"/exclusion-rules",
		{},
		{
			DATABASE_WRITER: { connectionString: writerUrl },
		},
	);
	assert.equal(response.status, 200);
	assert.equal(((await response.json()) as DocExclusionRules).can_undo, false);
});

test("the background job reads every partner's active rules and only counts hits", async () => {
	const rule = (
		await db.query(
			`insert into doc_exclusion_rule (owner_user_id, scope, match_value, label, reason)
			values ($1, 'work_kind', 'portal_upload', 'Portal uploads', 'Not mine') returning id`,
			[dell],
		)
	).rows[0].id;
	await db.query(
		"begin; set local role engine; set local engine.job = 'doc_work'",
	);
	try {
		const seen = await db.query(
			"select owner_user_id from doc_exclusion_rule where id = $1",
			[rule],
		);
		assert.equal(seen.rows[0]?.owner_user_id, dell);
		await db.query(
			"update doc_exclusion_rule set hit_count = hit_count + 1 where id = $1",
			[rule],
		);
		await assert.rejects(
			db.query(
				"update doc_exclusion_rule set label = 'Changed' where id = $1",
				[rule],
			),
			/permission denied/,
		);
	} finally {
		await db.query("rollback");
	}
	await db.query(
		`begin; set local role engine; set local engine.user_id = '${joe}'`,
	);
	try {
		assert.equal(
			(await db.query("select from doc_exclusion_rule where id = $1", [rule]))
				.rowCount,
			0,
			"a partner never sees the other partner's rules",
		);
	} finally {
		await db.query("rollback");
	}
});

test("add-doc-exclusion-rules.sql replays twice to exactly the fresh catalog", async (t) => {
	const copy = copyTest();
	await copy.setup();
	t.after(copy.cleanup);
	const catalogSql = await readFile(
		new URL("../scripts/catalog.sql", import.meta.url),
		"utf8",
	);
	const catalog = async () => {
		await copy.db.query(`begin read only; set local search_path to pg_catalog;
			set local time zone 'UTC'; set local quote_all_identifiers = off`);
		try {
			const { rows } = await copy.db.query<{ name: string }>(catalogSql, [
				true,
			]);
			const grants = await copy.db.query(`select relacl::text,
					array(select attname || '=' || attacl::text from pg_attribute
						where attrelid = c.oid and attacl is not null order by attnum) as columns
				from pg_class c where c.oid = 'next.doc_exclusion_rule'::regclass`);
			return {
				catalog: rows.filter(({ name }) => name.includes("doc_exclusion_rule")),
				grants: grants.rows,
			};
		} finally {
			await copy.db.query("rollback");
		}
	};
	const fresh = await catalog();
	assert.ok(fresh.catalog.length);
	await copy.db.query("drop table next.doc_exclusion_rule");
	const migration = await readSchema("add-doc-exclusion-rules.sql");
	await copy.db.query(migration);
	await copy.db.query(migration);
	assert.deepEqual(await catalog(), fresh);
});
