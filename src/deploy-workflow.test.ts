import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtempDisposable, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const checkout = join(import.meta.dirname, "..");
const workflow = readFileSync(
	join(checkout, ".github/workflows/deploy.yml"),
	"utf8",
);
const block = workflow.match(
	/^ {8}run: &deploy_script \|\n([\s\S]*?)(?=^ {6}- )/m,
)?.[1];
assert.ok(block, "The deploy workflow has a shared run block");
const script = block.replace(/^ {10}/gm, "");

const wrangler = `#!/bin/bash -eu
[[ $1 = wrangler ]]
command=$2
previous=$3
case "$command" in
  deployments|versions|triggers) command="$2 $3" ;;
esac
while [[ $# -gt 0 && $1 != --name ]]; do shift; done
name=$2
version=12345678-$name
host=$name.example.workers.dev
case "$command" in
  'deployments status')
    echo "status $name" >> "$TRACE"
    printf '{"versions":[{"percentage":100,"version_id":"before-%s"}]}\\n' "$name"
    ;;
  'versions upload')
    if [[ $PREVIEW = true ]]; then
      preview=$(printf ',"preview_url":"https://12345678-%s"' "$host")
    else
      preview=''
    fi
    printf '{"type":"version-upload","version_id":"%s"%s}\\n' \
      "$version" "$preview" >> "$WRANGLER_OUTPUT_FILE_PATH"
    ;;
  deploy)
    [[ $3 = --config ]]
    jq -e '.triggers.crons == null and .env.staging.triggers.crons == null' "$4" >/dev/null
    echo "deploy $name" >> "$TRACE"
    printf '{"type":"deploy","version_id":"deployed-%s","targets":["example.com","https://%s"]}\\n' \
      "$name" "$host" >> "$WRANGLER_OUTPUT_FILE_PATH"
    ;;
  'versions deploy') echo "promote $name" >> "$TRACE" ;;
  'triggers deploy') echo "triggers $name" >> "$TRACE" ;;
  rollback) echo "rollback $name $previous" >> "$TRACE" ;;
  *) exit 1 ;;
esac
`;

const curl = `#!/bin/bash -eu
[[ $4 = https://*.example.workers.dev/health ]]
host=\${4#https://}
name=\${host%%.*}
echo "health $name" >> "$TRACE"
name=\${name#12345678-}
version=deployed-$name
if [[ $PREVIEW = true ]]; then version=12345678-$name; fi
if [[ $name = "$FAIL_HEALTH" ]]; then version=before-$name; fi
printf '{"ok":true,"version":"%s"}\\n' "$version"
`;

const staging = "doctorcre-engine-staging";
const production = "doctorcre-engine";

async function deploy({
	migration = false,
	failedWorker = "",
	preview = false,
} = {}) {
	await using dir = await mkdtempDisposable(join(tmpdir(), "engine-deploy-"));
	const trace = join(dir.path, "trace");
	await Promise.all([
		symlink(join(checkout, "wrangler.jsonc"), join(dir.path, "wrangler.jsonc")),
		symlink(join(checkout, "node_modules"), join(dir.path, "node_modules")),
		writeFile(join(dir.path, "npx"), wrangler, { mode: 0o700 }),
		writeFile(join(dir.path, "curl"), curl, { mode: 0o700 }),
		writeFile(join(dir.path, "sleep"), "#!/bin/bash\nexit 0\n", {
			mode: 0o700,
		}),
	]);
	const run = spawnSync(
		"/usr/bin/env",
		[
			"-i",
			`PATH=${dir.path}:${process.env.PATH}`,
			`RUNNER_TEMP=${dir.path}`,
			`TRACE=${trace}`,
			"GITHUB_SHA=abcdef0123456789",
			`MIGRATION=${migration}`,
			`FAIL_HEALTH=${failedWorker}`,
			`PREVIEW=${preview}`,
			"/bin/bash",
			"-eo",
			"pipefail",
			"-c",
			script,
		],
		{ cwd: dir.path, encoding: "utf8" },
	);
	assert.ifError(run.error);
	const events = readFileSync(trace, "utf8").trimEnd().split("\n");
	return {
		...run,
		events: events.filter((event, i) => event !== events[i - 1]),
	};
}

function liveDeploy(name: string) {
	return [
		`status ${name}`,
		`deploy ${name}`,
		`health ${name}`,
		`triggers ${name}`,
	];
}

test("deploys each Worker without a preview URL and checks its live version before enabling triggers", async () => {
	const run = await deploy();
	assert.equal(run.status, 0, run.stdout + run.stderr);
	assert.deepEqual(run.events, [
		...liveDeploy(staging),
		...liveDeploy(production),
	]);
});

for (const failedWorker of [staging, production]) {
	test(`rolls back a failed live check on ${failedWorker} and stops`, async () => {
		const run = await deploy({ failedWorker });
		assert.equal(run.status, 1, run.stdout + run.stderr);
		assert.deepEqual(run.events, [
			...(failedWorker === production ? liveDeploy(staging) : []),
			...liveDeploy(failedWorker).slice(0, -1),
			`rollback ${failedWorker} before-${failedWorker}`,
		]);
		assert.doesNotMatch(run.stdout, /direct deploy \(migration\)/);
	});
}

test("a migration deploy stays forward only if the live check fails", async () => {
	const run = await deploy({ migration: true, failedWorker: staging });
	assert.equal(run.status, 1, run.stdout + run.stderr);
	assert.deepEqual(run.events, [`deploy ${staging}`, `health ${staging}`]);
	assert.match(run.stdout, /direct deploy \(migration\)/);
});

test("checks the preview before promoting when Wrangler provides one", async () => {
	const run = await deploy({ preview: true });
	assert.equal(run.status, 0, run.stdout + run.stderr);
	assert.deepEqual(
		run.events,
		[staging, production].flatMap((name) => [
			`status ${name}`,
			`health 12345678-${name}`,
			`promote ${name}`,
			`health ${name}`,
			`triggers ${name}`,
		]),
	);
});
