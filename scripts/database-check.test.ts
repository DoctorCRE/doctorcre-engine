import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { engineTestArgs } from "./database-check.ts";

test("test args stay plain without a JUnit path", () => {
	assert.deepEqual(engineTestArgs(4, ["engine/a.test.ts"]), [
		"--test",
		"--test-concurrency=4",
		"engine/a.test.ts",
	]);
	assert.deepEqual(engineTestArgs(4, ["engine/a.test.ts"], ""), [
		"--test",
		"--test-concurrency=4",
		"engine/a.test.ts",
	]);
});

test("test args add a spec report and a JUnit report", () => {
	assert.deepEqual(
		engineTestArgs(2, ["engine/a.test.ts", "engine/b.test.ts"], "out/j.xml"),
		[
			"--test",
			"--test-concurrency=2",
			"--test-reporter=spec",
			"--test-reporter-destination=stdout",
			"--test-reporter=junit",
			"--test-reporter-destination=out/j.xml",
			"engine/a.test.ts",
			"engine/b.test.ts",
		],
	);
});

test("a real run writes both passing and failing test names to the JUnit file", () => {
	const dir = mkdtempSync(join(tmpdir(), "junit-test-"));
	const testFile = join(dir, "sample.test.ts");
	const junitFile = join(dir, "junit.xml");
	writeFileSync(
		testFile,
		[
			'import assert from "node:assert/strict";',
			'import { test } from "node:test";',
			'test("sample passing case", () => {});',
			'test("sample failing case", () => assert.equal(1, 2));',
		].join("\n"),
	);
	const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
	const result = spawnSync(
		process.execPath,
		engineTestArgs(1, [testFile], junitFile),
		{ env, encoding: "utf8" },
	);
	assert.equal(result.status, 1);
	const xml = readFileSync(junitFile, "utf8");
	assert.match(xml, /<testsuites/);
	assert.match(xml, /sample passing case/);
	assert.match(xml, /sample failing case/);
	assert.match(xml, /<failure/);
});
