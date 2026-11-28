import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { readOntologyCatalog } from "../scripts/ontology-catalog.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import {
	docPreferencesForClaim,
	readDocPreferences,
} from "./doc-preferences.ts";
import { withPartnerAuth } from "./partner-auth.ts";
import { copyTest, readSchema } from "./test-copy.ts";
import { partnerApp } from "./worker.ts";

const appOrigin = "https://app.example.test";
const path = "/api/engine/doc/preferences";
const secret = randomBytes(32).toString("hex");
const users = { joe: randomUUID(), dell: randomUUID() };

type Preference = {
	key: string;
	scope: "personal" | "team";
	value: string;
	default_value: string;
	saved: boolean;
	options: { value: string; label: string }[];
};

test("Doc preferences are shared or private by key and restore defaults on removal", async (t) => {
	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	t.after(cleanup);
	const migration = await readSchema("add-doc-preferences.sql");
	await db.query(migration);
	const { rows: seeded } = await db.query(
		"select key, value from next.doc_preference_option order by key",
	);
	assert.deepEqual(seeded, [
		{ key: "deal_comparison_format", value: "side_by_side_table" },
		{ key: "draft_length", value: "standard" },
	]);
	await db.query(`insert into next.doc_preference_option (key, value, label, position) values
		('draft_length', 'short', 'Short', 2),
		('draft_length', 'detailed', 'Detailed', 3),
		('deal_comparison_format', 'bullet_list', 'Bullet list', 2)`);
	await db.query(await readSchema("partner-auth.sql"));
	for (const [slug, id] of Object.entries(users)) {
		await db.query("begin; set local engine.job = 'old_system'");
		await db.query(
			"insert into next.party (id, kind, name) values ($1, 'person', 'Example Partner')",
			[id],
		);
		await db.query("insert into next.app_user (id, slug) values ($1, $2)", [
			id,
			slug,
		]);
		await db.query("commit");
		await db.query(
			`insert into doctorcre_auth."user"
				(id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
			values ($1, $2, 'Example Partner', $1 || '@example.test', true, now(), now())`,
			[slug, id],
		);
		await db.query(
			`insert into doctorcre_auth.account
				(id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
			values ($1, $1, 'google', $1, now(), now())`,
			[slug],
		);
	}
	t.beforeEach(async () => {
		await db.query("delete from next.doc_preference");
	});
	const config = { appOrigin, connectionString, secret };
	async function session(slug: keyof typeof users) {
		const { id, token } = await withPartnerAuth(config, async ({ auth }) =>
			(await auth.$context).internalAdapter.createSession(slug),
		);
		const {
			rows: [session],
		} = await db.query<{ csrfToken: string }>(
			'select "csrfToken" from doctorcre_auth.session where id = $1',
			[id],
		);
		assert.ok(session);
		const signature = createHmac("sha256", secret)
			.update(token)
			.digest("base64");
		return {
			Cookie: `__Host-doctorcre_session=${encodeURIComponent(`${token}.${signature}`)}`,
			Origin: appOrigin,
			"Sec-Fetch-Site": "same-origin",
			"x-carr-csrf": session.csrfToken,
		};
	}

	const joe = await session("joe");
	const dell = await session("dell");
	const env = {
		DATABASE_WRITER: { connectionString },
		PARTNER_AUTH_DATABASE: { connectionString },
		PARTNER_APP_ORIGIN: appOrigin,
		PARTNER_AUTH_SECRET: secret,
	};
	async function request(headers: HeadersInit, body?: object) {
		return partnerApp.request(
			`${appOrigin}${path}`,
			{
				headers,
				...(body && { method: "POST", body: JSON.stringify(body) }),
			},
			env,
		);
	}
	async function read(headers: HeadersInit, key: string) {
		const response = await request(headers);
		assert.equal(response.status, 200, await response.clone().text());
		assert.equal(response.headers.get("Cache-Control"), "no-store");
		const { preferences } = await response.json<{
			preferences: Preference[];
		}>();
		const preference = preferences.find((entry) => entry.key === key);
		assert.ok(preference);
		return preference;
	}
	async function edit(
		headers: HeadersInit,
		key: string,
		value: string | null,
		status = 200,
	) {
		const response = await request(headers, {
			idempotency_key: randomUUID(),
			key,
			value,
		});
		assert.equal(response.status, status, await response.text());
	}
	const claim = (
		partner: keyof typeof users,
		workflow: Parameters<typeof docPreferencesForClaim>[1],
	) =>
		docLinkOwnerTransaction(connectionString, users[partner], async (tx) =>
			docPreferencesForClaim(await readDocPreferences(tx), workflow),
		);

	await t.test(
		"signed-in partners see defaults and each can update the shared format",
		async () => {
			for (const actor of [joe, dell]) {
				const preference = await read(actor, "deal_comparison_format");
				assert.equal(preference.scope, "team");
				assert.equal(preference.value, "side_by_side_table");
				assert.equal(preference.default_value, "side_by_side_table");
				assert.equal(preference.saved, false);
				assert.deepEqual(preference.options, [
					{ value: "side_by_side_table", label: "Side-by-side table" },
					{ value: "bullet_list", label: "Bullet list" },
				]);
			}
			await edit(joe, "deal_comparison_format", "bullet_list");
			assert.equal(
				(await read(dell, "deal_comparison_format")).value,
				"bullet_list",
			);
			for (const partner of ["joe", "dell"] as const)
				assert.deepEqual(await claim(partner, "deal_comparison"), {
					deal_comparison_format: "bullet_list",
				});
			await edit(dell, "deal_comparison_format", "side_by_side_table");
			assert.equal(
				(await read(joe, "deal_comparison_format")).value,
				"side_by_side_table",
			);
			await edit(dell, "deal_comparison_format", "bullet_list");
			await edit(joe, "deal_comparison_format", null);
			assert.equal(
				(await read(dell, "deal_comparison_format")).value,
				"side_by_side_table",
			);
			assert.equal((await read(dell, "deal_comparison_format")).saved, false);
			for (const partner of ["joe", "dell"] as const)
				assert.deepEqual(await claim(partner, "deal_comparison"), {
					deal_comparison_format: "side_by_side_table",
				});
		},
	);

	await t.test(
		"draft choices stay private, invalid values refuse, and deletion restores Standard",
		async () => {
			assert.equal((await read(joe, "draft_length")).scope, "personal");
			await edit(joe, "draft_length", "short");
			assert.equal((await read(joe, "draft_length")).value, "short");
			assert.equal((await read(dell, "draft_length")).value, "standard");
			assert.deepEqual(await claim("joe", "email_reply"), {
				draft_length: "short",
			});
			assert.deepEqual(await claim("dell", "email_reply"), {
				draft_length: "standard",
			});
			assert.deepEqual(await claim("joe", "other"), {});
			assert.deepEqual(await claim("joe", "deal_comparison"), {
				deal_comparison_format: "side_by_side_table",
			});
			await edit(dell, "draft_length", "detailed");
			await edit(joe, "draft_length", "bullet_list", 400);
			await edit(joe, "unknown", "standard", 400);
			assert.equal((await read(joe, "draft_length")).value, "short");
			await edit(joe, "draft_length", null);
			assert.equal((await read(joe, "draft_length")).value, "standard");
			assert.equal((await read(joe, "draft_length")).saved, false);
			assert.equal((await read(dell, "draft_length")).value, "detailed");
			assert.deepEqual(await claim("joe", "email_reply"), {
				draft_length: "standard",
			});
			assert.deepEqual(await claim("dell", "email_reply"), {
				draft_length: "detailed",
			});
		},
	);

	await t.test("write proofs and receipt replay protect changes", async () => {
		await edit({}, "deal_comparison_format", "bullet_list", 401);
		for (const name of ["Origin", "Sec-Fetch-Site", "x-carr-csrf"]) {
			const missing = new Headers(joe);
			missing.delete(name);
			await edit(missing, "deal_comparison_format", "bullet_list", 403);
		}
		assert.equal(
			(await read(joe, "deal_comparison_format")).value,
			"side_by_side_table",
		);
		const save = {
			idempotency_key: randomUUID(),
			key: "deal_comparison_format",
			value: "bullet_list",
		};
		const first = await request(joe, save);
		assert.equal(first.status, 200, await first.clone().text());
		await edit(dell, "deal_comparison_format", "side_by_side_table");
		const replay = await request(joe, save);
		assert.equal(replay.status, 200);
		assert.deepEqual(await replay.json(), {
			...(await first.json<object>()),
			replayed: true,
		});
		assert.equal(
			(await read(joe, "deal_comparison_format")).value,
			"side_by_side_table",
		);
		assert.equal((await request(dell, save)).status, 409);
	});

	await t.test(
		"the database refuses foreign personal reads and writes from a mail job",
		async () => {
			await edit(joe, "draft_length", "short");
			await edit(joe, "deal_comparison_format", "bullet_list");
			await db.query("begin; set local role engine");
			try {
				await db.query("select set_config('engine.user_id', $1, true)", [
					users.dell,
				]);
				const { rows } = await db.query(
					"select value from next.doc_preference",
				);
				assert.deepEqual(rows, [{ value: "bullet_list" }]);
				await db.query("set local engine.job = 'mail_capture'");
				assert.equal(
					(await db.query("select value from next.doc_preference")).rowCount,
					0,
				);
				await assert.rejects(
					db.query(
						"insert into next.doc_preference (key, scope, value) values ('deal_comparison_format', 'team', 'bullet_list')",
					),
					{ code: "42501" },
				);
			} finally {
				await db.query("rollback");
			}
			assert.deepEqual(await claim("joe", "email_reply"), {
				draft_length: "short",
			});
		},
	);

	await t.test(
		"the migration can run twice and leaves a saved choice and an inactive proposal",
		async () => {
			await edit(joe, "draft_length", "short");
			await db.query(migration);
			assert.deepEqual(await claim("joe", "email_reply"), {
				draft_length: "short",
			});
			const { rows } = await db.query(
				"select key, active from next.ontology_release where key in ('open-deals-1', 'doc-preferences-s7') order by key",
			);
			assert.deepEqual(rows, [
				{ key: "doc-preferences-s7", active: false },
				{ key: "open-deals-1", active: true },
			]);
		},
	);

	await t.test(
		"the proposal covers the installed tables and Publisher cannot approve it",
		async () => {
			await db.query("begin; set local engine.job = 'publisher'");
			try {
				await assert.rejects(
					db.query(`update next.ontology_revision set status = 'approved'
						where kind = 'concept' and key = 'doc_preference' and version = 1`),
					{
						code: "23514",
						message: /A signed-in partner decides ontology proposals/,
					},
				);
			} finally {
				await db.query("rollback");
			}
			const bindings = await db.query<{ reference: string }>(`
				select s.reference from next.ontology_source s
				join next.ontology_revision r using (kind, key, version)
				where r.status = 'proposed' and s.reference ~ '^next[.]doc_preference(_key|_option)?:'
				order by s.reference collate "C"
			`);
			await db.query("set search_path = pg_catalog");
			try {
				const objects = await readOntologyCatalog(db);
				assert.deepEqual(
					bindings.rows.map(({ reference }) => reference),
					objects
						.filter(({ object }) =>
							/^next\.doc_preference(_key|_option)?$/.test(object),
						)
						.map(({ object, kind, name }) => [object, kind, name].join(":"))
						.sort(),
				);
			} finally {
				await db.query("set search_path = next");
			}
		},
	);
});
