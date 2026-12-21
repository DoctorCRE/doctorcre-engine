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
		([, name]) => name?.split(" ${{", 1)[0],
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
		"Run production signed-in screen check",
		"App production was already live",
		"Both Workers verified",
	];
	assert.deepEqual(
		steps.filter((step) => step && stages.includes(step)),
		stages,
	);
});

test("production signed-in verification receives its credentials and deployed version", () => {
	const workflow = readFileSync(
		new URL("../.github/workflows/deploy.yml", import.meta.url),
		"utf8",
	);
	const step = workflow
		.split("      - name: Run production signed-in screen check\n")[1]
		?.split("\n      - ")[0];
	assert.ok(step);
	assert.ok(
		workflow.includes(
			"      ENGINE_PRODUCTION_ORIGIN: https://doctorcre-engine.joe-bookout-carr-us.workers.dev\n",
		),
	);
	assert.ok(step.includes("        timeout-minutes: 4\n"));
	assert.ok(step.includes("        working-directory: app\n"));
	for (const secret of [
		"AGENT_VERIFY_ACCESS_CLIENT_ID",
		"AGENT_VERIFY_ACCESS_CLIENT_SECRET",
	]) {
		assert.ok(
			step.includes(`          ${secret}: \${{ secrets.${secret} }}\n`),
		);
	}
	assert.ok(
		step.includes(
			`          VERSION: \${{ steps.app_production.outputs.provider_version_id }}\n`,
		),
	);
	assert.ok(
		step.includes(
			'        run: node scripts/verify-signed-in-screens.ts "$ENGINE_PRODUCTION_ORIGIN" "$APP_PRODUCTION_ORIGIN" "$VERSION"',
		),
	);
});
