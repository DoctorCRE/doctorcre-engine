import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";

for (const [name, file] of [
	["Engine deploy baselines", "engine-baseline.test.py"],
	["Engine deploy and rollback", "engine-deploy.test.py"],
] as const) {
	test(name, () => {
		const result = spawnSync(
			"python3",
			[fileURLToPath(new URL(file, import.meta.url))],
			{ encoding: "utf8" },
		);
		assert.ifError(result.error);
		assert.equal(result.status, 0, result.stdout + result.stderr);
	});
}

test("both staging Workers are verified before either production promotion", () => {
	const workflow = readFileSync(
		new URL("../.github/workflows/deploy.yml", import.meta.url),
		"utf8",
	);
	const steps = Array.from(
		workflow.matchAll(/^ {6}- name: (.+)$/gm),
		([, name]) => name,
	);
	const stages = [
		"Deploy Engine staging migrations",
		"Deploy Engine staging",
		"Engine staging verified",
		"Deploy App staging",
		"Verify App staging",
		"Deploy Engine production migrations",
		"Deploy Engine production",
		"Engine production verified",
		"Deploy App production",
		"Verify App production",
		"Run production Chromium smoke",
	];
	assert.deepEqual(
		steps.filter((step) => step && stages.includes(step)),
		stages,
	);
});
