import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { URL } from "node:url";
import pg from "pg";
import {
	dropTestDatabase,
	testDatabaseName,
	withAdmin,
} from "../scripts/test-database.ts";
import { closeTestPools } from "./test-pool.ts";

export function readSchema(file: string): Promise<string> {
	return readFile(new URL(`../schema/${file}`, import.meta.url), "utf8");
}

export function useFixturePartners(db: pg.Client) {
	return db.query(`alter table app_user alter column is_account_partner
		set expression as (slug in ('partner_a', 'partner_b'))`);
}

export function copyTest({
	databaseCreated,
	template,
}: {
	databaseCreated?: () => void;
	template?: string;
} = {}) {
	const name = testDatabaseName();
	const url = new URL(
		process.env.TEST_DATABASE_URL ?? "postgres://postgres@127.0.0.1/postgres",
	);
	url.pathname = `/${name}`;
	const db = new pg.Client({
		connectionString: url.href,
		options: "-c search_path=next -c TimeZone=UTC",
	});
	const setup = async () => {
		const snapshot = template ?? process.env.TEST_COPY_SNAPSHOT;
		assert.ok(snapshot, "Run npm run check");
		await withAdmin(async (admin) => {
			await admin.query(
				`create database "${name}" template "${snapshot}" strategy file_copy`,
			);
			databaseCreated?.();
			// Compiling the copy queries costs more than running them on small fixtures.
			await admin.query(
				`alter database "${name}" set jit = off;
				alter database "${name}" set synchronous_commit = off`,
			);
		});
		await db.connect();
	};
	const cleanup = async () => {
		await closeTestPools(name);
		await db.end();
		await dropTestDatabase(name);
	};
	return { db, setup, cleanup, connectionString: url.href, database: name };
}
