import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { promisify } from "node:util";
import { copyTest } from "./test-copy.ts";

const run = promisify(execFile);

async function drift(target: string) {
	try {
		const { stdout } = await run(
			process.execPath,
			["scripts/schema-drift.ts", "--next"],
			{ env: { ...process.env, SCHEMA_DATABASE_URL: target } },
		);
		return { code: 0, stdout };
	} catch (error) {
		if (!(error instanceof Error && "stdout" in error && "code" in error))
			throw error;
		return { code: error.code, stdout: error.stdout };
	}
}

async function onCopy(use: (target: ReturnType<typeof copyTest>) => unknown) {
	const target = copyTest();
	await target.setup();
	try {
		await use(target);
	} finally {
		await target.cleanup();
	}
}

test("a database built from next.sql matches a fresh next.sql catalog", () =>
	onCopy(async ({ connectionString }) => {
		assert.deepEqual(await drift(connectionString), { code: 0, stdout: "" });
	}));

test("a dropped table, a changed column or policy and an extra table are each reported", () =>
	onCopy(async ({ db, connectionString }) => {
		await db.query(`
			drop table deal_watch_delivery;
			alter table doc_link_provider alter column unavailable_reason set not null;
			drop policy doc_grant_owner on doc_grant;
			create table example_extra (id integer)`);
		assert.deepEqual(await drift(connectionString), {
			code: 1,
			stdout: [
				"Missing: next.deal_watch_delivery",
				"Changed: next.doc_grant",
				"Changed: next.doc_link_provider",
				"Additional: next.example_extra",
				"",
			].join("\n"),
		});
	}));
