import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { URL } from "node:url";

function workflow(name: string) {
	return readFileSync(
		new URL(`../.github/workflows/${name}.yml`, import.meta.url),
		"utf8",
	);
}

function shellStep(source: string, name: string) {
	const step = source
		.split(`      - name: ${name}\n`)[1]
		?.split("\n      - ")[0];
	const command = step?.split("        run: |\n")[1];
	assert.ok(command, `Shell step missing: ${name}`);
	return command;
}

function runShell(command: string, env: Record<string, string>) {
	const assignments = Object.entries(env).map(
		([key, value]) => `${key}=${value}`,
	);
	return spawnSync(
		"env",
		["-i", ...assignments, "bash", "-e", "-o", "pipefail", "-c", command],
		{ encoding: "utf8", timeout: 5_000 },
	);
}

for (const [name, job, environment, schedule, enabled, secrets] of [
	[
		"backup-nightly",
		"backup",
		"backup",
		"35 2 * * *",
		"CLOUD_BACKUP",
		[
			"BACKUP_DATABASE_URL",
			"BACKUP_AGE_RECIPIENT",
			"BACKUP_R2_ACCESS_KEY_ID",
			"BACKUP_R2_SECRET_ACCESS_KEY",
		],
	],
	[
		"edge-liveness",
		"liveness",
		"liveness",
		"10 5,11,17,23 * * *",
		"EDGE_LIVENESS",
		[
			"LIVENESS_ACCESS_CLIENT_ID",
			"LIVENESS_ACCESS_CLIENT_SECRET",
			"LIVENESS_HEALTHCHECKS_PING_URL",
		],
	],
] as const) {
	test(`${name} preserves its schedule and fences scheduled access behind its protected environment and the cutover variable`, () => {
		const source = workflow(name);
		assert.match(
			source,
			/^on:\n {2}schedule:\n {4}- cron: "([^"]+)"\n {2}workflow_dispatch: \{\}$/m,
		);
		assert.equal(source.match(/cron: "([^"]+)"/)?.[1], schedule);
		assert.ok(
			source.includes(
				`jobs:\n  ${job}:\n    environment: ${environment}\n    if: github.event_name == 'workflow_dispatch' || vars.DOCTORCRE_${enabled}_ENABLED == 'true'\n`,
			),
		);
		assert.deepEqual(
			Array.from(source.matchAll(/secrets\.(\w+)/g), ([, secret]) => secret),
			secrets.map((secret) => `DOCTORCRE_${secret}`),
		);
		assert.doesNotMatch(source, /carr-system|CARR_|carr_contract|carr_backup/);
	});
}

test("only the encrypted backup is uploaded, with 3 days of retention", () => {
	const source = workflow("backup-nightly");
	assert.match(source, /\/usr\/lib\/postgresql\/18\/bin/);
	assert.ok(
		source.includes(
			"vars.DOCTORCRE_BACKUP_SCHEMAS || 'next doctorcre_auth public ops'",
		),
	);
	assert.match(
		source,
		/path: \$\{\{ runner\.temp \}\}\/doctorcre-backup\.dump\.age\n {10}if-no-files-found: error\n {10}retention-days: 3/,
	);
});

test("the encrypted backup skips the public Actions artifact once R2 is configured", () => {
	assert.match(
		workflow("backup-nightly"),
		/- name: Upload encrypted backup\n {8}if: vars\.DOCTORCRE_BACKUP_R2_BUCKET == ''\n/,
	);
});

test("the privacy corpus is read only by the protected push and merge queue job", () => {
	const source = workflow("check");
	assert.equal(source.split("secrets.DOCTORCRE_PRIVACY_CORPUS_JSON").length, 2);
	const job = source.split("\n  app-privacy:\n")[1]?.split("\n\n")[0];
	assert.ok(job, "app-privacy job missing");
	assert.match(job, /^ {4}environment: privacy$/m);
	assert.ok(
		job.includes(
			"if: needs.changes.outputs.app == 'true' && (github.event_name == 'merge_group' || github.event_name == 'push')",
		),
	);
	assert.match(job, /secrets\.DOCTORCRE_PRIVACY_CORPUS_JSON/);
	assert.match(source, /^ {8}app-privacy,$/m);
});

test("edge liveness runs the shared probe from the workflow entry point", () => {
	assert.match(
		workflow("edge-liveness"),
		/^ {8}run: node engine\/uptime\/cloud\.ts$/m,
	);
});

test("the backup step uses the approved schemas and never publishes a partial dump", async () => {
	await using fixture = await mkdtempDisposable(
		join(tmpdir(), "cloud-backup-"),
	);
	const { path } = fixture;
	const database =
		"postgresql://fixture:synthetic-password@db.example.invalid/db";
	const artifact = join(path, "doctorcre-backup.dump.age");
	writeFileSync(
		join(path, "pg_dump"),
		`#!/bin/bash
printf '%s\\n' "$@" > "$RUNNER_TEMP/dump-args"
printf 'fixture plaintext'
echo 'synthetic-password' >&2
exit "\${DUMP_STATUS:-0}"
`,
		{ mode: 0o700 },
	);
	writeFileSync(
		join(path, "age"),
		"#!/bin/bash\ncat >/dev/null\nprintf 'fixture ciphertext'\n",
		{ mode: 0o700 },
	);
	const command = shellStep(
		workflow("backup-nightly"),
		"Create encrypted backup",
	);
	const run = (overrides: Record<string, string>) =>
		runShell(command, {
			PATH: `${path}:${process.env.PATH}`,
			RUNNER_TEMP: path,
			BACKUP_DATABASE_URL: database,
			BACKUP_AGE_RECIPIENT: "fixture-recipient",
			BACKUP_SCHEMAS: "next doctorcre_auth public ops",
			...overrides,
		});
	const failure = run({ DUMP_STATUS: "1" });
	assert.equal(failure.status, 1, failure.stderr);
	assert.throws(() => readFileSync(artifact), { code: "ENOENT" });
	assert.doesNotMatch(
		failure.stdout + failure.stderr,
		/fixture plaintext|synthetic-password/,
	);

	const invalid = run({ BACKUP_SCHEMAS: "next\nunapproved" });
	assert.equal(invalid.status, 1);
	assert.throws(() => readFileSync(artifact), { code: "ENOENT" });

	const success = run({});
	assert.equal(success.status, 0, success.stdout + success.stderr);
	assert.equal(readFileSync(artifact, "utf8"), "fixture ciphertext");
	const args = readFileSync(join(path, "dump-args"), "utf8")
		.trimEnd()
		.split("\n");
	assert.ok(args.includes(`--dbname=${database}`));
	assert.deepEqual(
		args.filter((arg) => arg.startsWith("--schema=")),
		[
			"--schema=next",
			"--schema=doctorcre_auth",
			"--schema=public",
			"--schema=ops",
		],
	);
	assert.doesNotMatch(
		success.stdout + success.stderr,
		/fixture plaintext|synthetic-password/,
	);
});

test("R2 success requires independently reading back matching ciphertext", async () => {
	await using fixture = await mkdtempDisposable(
		join(tmpdir(), "cloud-archive-"),
	);
	const { path } = fixture;
	writeFileSync(join(path, "doctorcre-backup.dump.age"), "fixture ciphertext");
	writeFileSync(
		join(path, "aws"),
		`#!/bin/bash
case "$4" in
  s3://*) cp "$3" "$RUNNER_TEMP/remote-object" ;;
  *)
    if [ "$MISMATCH" = 1 ]; then
      printf 'fixture mismatch' > "$4"
    else
      cp "$RUNNER_TEMP/remote-object" "$4"
    fi ;;
esac
`,
		{ mode: 0o700 },
	);
	const command = shellStep(
		workflow("backup-nightly"),
		"Archive and verify encrypted backup in R2",
	);
	const run = (overrides: Record<string, string>) =>
		runShell(command, {
			PATH: `${path}:${process.env.PATH}`,
			RUNNER_TEMP: path,
			GITHUB_RUN_ID: "1",
			GITHUB_RUN_ATTEMPT: "1",
			...overrides,
		});
	assert.match(run({}).stdout, /R2 archive is not configured/);
	assert.equal(run({ AWS_ACCESS_KEY_ID: "fixture-key" }).status, 1);
	const config = {
		AWS_ACCESS_KEY_ID: "fixture-key",
		AWS_SECRET_ACCESS_KEY: "fixture-secret",
		R2_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
		R2_BUCKET: "fixture-backup",
	};
	assert.equal(run({ ...config, MISMATCH: "1" }).status, 1);
	const success = run(config);
	assert.equal(success.status, 0, success.stdout + success.stderr);
	assert.match(success.stdout, /R2 readback matched the encrypted backup/);
});
