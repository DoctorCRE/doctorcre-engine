import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
	mkdirSync,
	mkdtempDisposableSync,
	readFileSync,
	realpathSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, type TestContext, test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { readDocLinkConfig, runDocLink } from "../scripts/doc-link.ts";

const engine = "https://engine.example.test";
const firstCredential = "x".repeat(43);
const secondCredential = "y".repeat(43);
const label = "com.doctorcre.doc-link";
const installer = new URL("../scripts/install-doc-link.ts", import.meta.url);
const installerTimeoutMs = 60_000;
const wrapper = fileURLToPath(
	new URL("../scripts/install-doc-link.sh", import.meta.url),
);

function fakeMac(
	t: TestContext,
	{
		installed = true,
		signedIn = true,
		subscriptionType = "pro",
		engineStatus = 204,
		bootout = "immediate",
		registerRejectedJob = false,
	}: {
		installed?: boolean;
		signedIn?: boolean;
		subscriptionType?: string | null;
		engineStatus?: number;
		bootout?: "immediate" | "delayed" | "stuck";
		registerRejectedJob?: boolean;
	} = {},
) {
	const directory = mkdtempDisposableSync(join(process.cwd(), ".scratch."));
	t.after(() => directory.remove());
	const scratch = directory.path;
	const home = join(scratch, "Home & files");
	const bin = join(scratch, "bin");
	const claude = join(home, ".local/bin/claude");
	const commands = join(scratch, "commands");
	const agent = join(home, "Library", "LaunchAgents", `${label}.plist`);
	const config = join(
		home,
		"Library",
		"Application Support",
		"DoctorCRE Doc",
		"link.json",
	);
	const loaded = join(scratch, "loaded");
	const stopping = join(scratch, "stopping");
	const rejectBootstrap = join(scratch, "reject-bootstrap");
	const oldConfig = join(scratch, "old-config");
	const oldAgent = join(scratch, "old-agent");
	let invocationNumber = 0;
	const codex = join(bin, "codex cli");
	const docCodexHome = join(home, "doc-codex");

	mkdirSync(bin);
	mkdirSync(join(home, ".local/bin"), { recursive: true });
	mkdirSync(docCodexHome, { mode: 0o700 });
	writeFileSync(commands, "");
	const claudeFixture = join(scratch, "claude-fixture");
	writeFileSync(
		claudeFixture,
		`#!/bin/sh
printf 'claude %s\n' "$*" >> "${commands}"
test -z "\${DOC_LINK_CREDENTIAL+x}" || exit 3
case "$*" in *" auth status") ;; *) exit 3;; esac
printf '%s\n' '${JSON.stringify({ loggedIn: signedIn, authMethod: signedIn ? "claude.ai" : "none", ...(subscriptionType === null ? {} : { subscriptionType }) })}'
exit ${signedIn ? 0 : 1}
`,
		{ mode: 0o700 },
	);

	function command(name: string, body: string) {
		writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o700 });
	}
	const plutil = join(bin, "plutil");
	command("uname", "printf '%s\\n' Darwin");
	command("launchctl", "exit 3");
	command(
		"curl",
		`printf 'curl %s\n' "$*" >> "${commands}"
printf '%s\n' '/bin/cp "${claudeFixture}" "${claude}"'`,
	);
	if (installed)
		writeFileSync(claude, readFileSync(claudeFixture), { mode: 0o700 });

	const env = {
		HOME: home,
		NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE,
		PATH: `${bin}:/usr/bin:/bin`,
		POST_MEDIA_BUCKET: process.env.POST_MEDIA_BUCKET,
		PARTNER_APP_ORIGIN: process.env.PARTNER_APP_ORIGIN,
		OWN_CLAUDE_RESOURCE: process.env.OWN_CLAUDE_RESOURCE,
		CLIENT_WEBSITE_ORIGIN: process.env.CLIENT_WEBSITE_ORIGIN,
		CLIENT_PORTAL_ORIGIN: process.env.CLIENT_PORTAL_ORIGIN,
		MARKETING_INQUIRY_ORIGIN: process.env.MARKETING_INQUIRY_ORIGIN,
		APP_DOOR_KEY: "",
		PORTAL_TURNSTILE_SITE_KEY: "",
		PORTAL_TURNSTILE_SECRET: "",
		PORTAL_SESSION_SECRET: "",
		INQUIRY_TURNSTILE_SITE_KEY: "",
		INQUIRY_TURNSTILE_SECRET: "",
		INQUIRY_FORM_SECRET: "",
		DOC_BACKUP: process.env.DOC_BACKUP,
		DOC_BACKUP_MODEL: process.env.DOC_BACKUP_MODEL,
		DEALS_READ_SCHEMA: "next",
		HOME_INBOX_READ_SCHEMA: "next",
		LEADS_READ_SCHEMA: "next",
		DIRECTORY_READ_SCHEMA: "next",
		INVOICES_READ_SCHEMA: "next",
		SEARCH_READ_SCHEMA: "next",
		ACTIVITY_READ_SCHEMA: "next",
		RELATIONSHIPS_READ_SCHEMA: "next",
	} as const;
	function prepareRun(
		input = firstCredential,
		{
			args = [engine],
			codexDirectory,
			polls,
			pauseAtPoll = false,
			unavailableOrigin,
		}: {
			args?: string[];
			codexDirectory?: string | undefined;
			polls?: [string, number, string?][] | undefined;
			pauseAtPoll?: boolean;
			unavailableOrigin?: string;
		} = {},
	) {
		const invocation = join(scratch, `run-installer-${++invocationNumber}.mjs`);
		writeFileSync(
			invocation,
			`
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { once } from "node:events";
import { appendFileSync, copyFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const paths = ${JSON.stringify({ commands, agent, config, loaded, stopping, rejectBootstrap, oldConfig, oldAgent })};
function finishStop() {
	if (${bootout === "delayed"} && existsSync(paths.stopping)) {
		unlinkSync(paths.stopping);
		unlinkSync(paths.loaded);
	}
}
function matchesSnapshot(current, saved) {
	return existsSync(current) && existsSync(saved) &&
		readFileSync(current).equals(readFileSync(saved));
}
function launchctl(args) {
	appendFileSync(paths.commands, "launchctl " + args.join(" ") + "\\n");
	switch (args[0]) {
		case "print":
			if (!args[1]?.endsWith("/${label}")) return 0;
			if (!existsSync(paths.loaded)) return 113;
			finishStop();
			return 0;
		case "enable":
			return 0;
		case "bootout":
			if (!existsSync(paths.loaded)) return 3;
			if (${bootout === "immediate"}) unlinkSync(paths.loaded);
			else writeFileSync(paths.stopping, "");
			return 0;
		case "bootstrap":
			if (existsSync(paths.loaded)) {
				finishStop();
				return 5;
			}
			if (existsSync(paths.rejectBootstrap) && (
				!matchesSnapshot(paths.config, paths.oldConfig) ||
				!matchesSnapshot(paths.agent, paths.oldAgent)
			)) {
				if (${registerRejectedJob}) copyFileSync(paths.agent, paths.loaded);
				return 7;
			}
			if (args[2] !== paths.agent) return 1;
			copyFileSync(paths.agent, paths.loaded);
			return 0;
		default:
			return 3;
	}
}
const spawnSync = childProcess.spawnSync;
childProcess.spawnSync = (command, args, options) => {
	if (command === "launchctl") return { status: launchctl(args) };
	if (command !== ${JSON.stringify(plutil)}) return spawnSync(command, args, options);
	assert.deepEqual(args, [
		"-extract", "EnvironmentVariables.CODEX_HOME", "raw", "-o", "-", "--", "-",
	]);
	const value = /<key>EnvironmentVariables<\\/key>\\s*<dict>[^]*?<key>CODEX_HOME<\\/key>\\s*<string>(.*?)<\\/string>/s.exec(options.input)?.[1];
	if (value === undefined) return { status: 1 };
	const entities = { amp: "&", lt: "<", gt: ">" };
	return { status: 0, stdout: value.replace(/&(amp|lt|gt);/g, (_, name) => entities[name]) + "\\n" };
};
syncBuiltinESMExports();
const polls = ${JSON.stringify(polls ?? null)};
let fetchError;
let paused = false;
globalThis.fetch = async (url, init) => {
	try {
	const request = new Request(url, init);
	assert.equal(request.method, "POST");
	const credential = request.headers.get("Authorization")?.slice(7);
	if (${pauseAtPoll} && !paused) {
		paused = true;
		const proceed = once(process, "message");
		process.send("poll");
		await proceed;
		process.disconnect();
	}
	const requestOrigin = new URL(request.url).origin;
	if (requestOrigin === ${JSON.stringify(unavailableOrigin)}) {
		appendFileSync(${JSON.stringify(commands)}, "unavailable origin contacted\\n");
		return new Response(null, { status: 503 });
	}
	if (${pauseAtPoll} && requestOrigin !== ${JSON.stringify(args.at(-1))})
		return new Response(null, { status: 204 });
	const [expectedCredential, status, origin] = polls?.shift() ?? [];
	if (polls) assert.equal(credential, expectedCredential);
	else assert.ok([${JSON.stringify(firstCredential)}, ${JSON.stringify(secondCredential)}].includes(credential));
	assert.equal(request.url, new URL("/api/engine/doc/link/claim", origin ?? ${JSON.stringify(args.at(-1))}).href);
	assert.equal(request.headers.get("Doc-Link-Readiness"), null);
	assert.equal(request.headers.get("Cookie"), null);
	assert.equal(request.redirect, "error");
	appendFileSync(${JSON.stringify(commands)}, "engine credential checked\\n");
	return new Response(null, {
		status: status ?? ${engineStatus},
	});
	} catch (error) {
		fetchError = error;
		throw error;
	}
};
const { installDocLink } = await import(${JSON.stringify(installer.href)});
await installDocLink(process.argv.slice(2), {
	plutil: ${JSON.stringify(plutil)},
	wait: async () => {},
});
if (fetchError) throw fetchError;
if (polls) assert.equal(polls.length, 0);
`,
		);
		return {
			argv: [invocation, ...args],
			env: { ...env, CODEX_HOME: codexDirectory },
			input: `${input}\n`,
		};
	}
	function run(...args: Parameters<typeof prepareRun>) {
		const { argv, env, input } = prepareRun(...args);
		return new Promise<{ status: number; stdout: string; stderr: string }>(
			(resolve, reject) => {
				const child = execFile(
					process.execPath,
					argv,
					{
						env,
						timeout: installerTimeoutMs,
						killSignal: "SIGKILL",
					},
					(error, stdout, stderr) => {
						if (error?.killed) {
							reject(
								new Error(
									`Doc link installer fixture timed out after ${installerTimeoutMs} ms`,
									{ cause: error },
								),
							);
							return;
						}
						const status = error ? error.code : 0;
						if (typeof status !== "number") {
							reject(error);
							return;
						}
						resolve({ status, stdout, stderr });
					},
				);
				child.stdin?.on("error", reject);
				child.stdin?.end(input);
			},
		);
	}
	function start(...args: Parameters<typeof prepareRun>) {
		const prepared = prepareRun(...args);
		const child = spawn(process.execPath, prepared.argv, {
			env: prepared.env,
			stdio: ["pipe", "pipe", "pipe", "ipc"],
		});
		assert.ok(child.stdin && child.stdout && child.stderr);
		let stderr = "";
		child.stdout.resume();
		child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
			stderr += chunk;
		});
		const done = new Promise<{ status: number | null; stderr: string }>(
			(done) => child.once("close", (status) => done({ status, stderr })),
		);
		child.stdin.end(prepared.input);
		t.after(async () => {
			if (child.exitCode === null) child.kill();
			await done;
		});
		return { child, done };
	}
	function runCodex({
		codexDirectory = docCodexHome,
		defaultBackend = "codex",
		input = firstCredential,
		polls,
		version = "codex-cli 0.172.0",
		plan = "plus",
		signedIn = true,
	}: {
		codexDirectory?: string | null;
		defaultBackend?: "claude" | "codex";
		input?: string;
		polls?: [string, number, string?][];
		version?: string;
		plan?: string;
		signedIn?: boolean;
	} = {}) {
		writeFileSync(
			codex,
			`#!/bin/sh
printf 'codex %s\n' "$1" >> "${commands}"
[ "$CODEX_HOME" = "${codexDirectory ?? join(home, ".codex")}" ] || exit 3
case "$1" in
	--version) printf '%s\n' '${version}' ;;
	login)
		[ "$2" = status ] || exit 3
		case "$*" in *'cli_auth_credentials_store="auto"'*) ;; *) exit 3;; esac
		printf '%s\n' '${signedIn ? "Logged in using ChatGPT" : "Not logged in"}' >&2
		exit ${signedIn ? 0 : 1} ;;
	app-server)
		while IFS= read -r request; do
			case "$request" in
				*'"method":"account/read"'*)
					printf '%s\n' '{"id":2,"result":{"requiresOpenaiAuth":true,"account":{"type":"chatgpt","planType":"${plan}"}}}'
					;;
			esac
		done ;;
	*) exit 3 ;;
esac
`,
			{ mode: 0o700 },
		);
		if (defaultBackend === "claude") {
			symlinkSync(codex, join(bin, "codex"));
			return run(input, { codexDirectory: codexDirectory ?? undefined, polls });
		}
		return run(input, {
			args: ["--codex", codex, engine],
			codexDirectory: codexDirectory ?? undefined,
			polls,
		});
	}
	return {
		run,
		start,
		runCodex,
		home,
		bin,
		env,
		claude,
		codex,
		docCodexHome,
		agent,
		config,
		commands,
		loaded,
		rejectBootstrap(preserve = false) {
			writeFileSync(rejectBootstrap, "");
			if (preserve) {
				writeFileSync(oldConfig, readFileSync(config), { mode: 0o600 });
				writeFileSync(oldAgent, readFileSync(agent), { mode: 0o600 });
			}
		},
	};
}

describe("Doc Link setup", { concurrency: 3 }, () => {
	test("Codex setup verifies the credential and loads the same job without using Claude", async (t) => {
		const mac = fakeMac(t, { installed: false });
		mkdirSync(join(mac.home, ".claude"));
		writeFileSync(join(mac.home, ".claude", "remote-settings.json"), "{}");
		const result = await mac.runCodex();
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.stdout.trim(), "Doc link is ready.");
		assert.equal(statSync(mac.config).mode & 0o777, 0o600);
		assert.deepEqual(JSON.parse(readFileSync(mac.config, "utf8")), {
			engine,
			credential: firstCredential,
			default_backend: "codex",
			backends: [{ backend: "codex", binary: mac.codex }],
			codex_home: mac.docCodexHome,
		});
		const commands = readFileSync(mac.commands, "utf8");
		assert.match(
			commands,
			/codex app-server\n[\s\S]*engine credential checked\n[\s\S]*launchctl bootstrap/,
		);
		assert.doesNotMatch(commands, /claude|curl/);
	});

	test("Codex setup accepts a supported stable CLI with build metadata", async (t) => {
		const mac = fakeMac(t, { installed: false });
		const result = await mac.runCodex({ version: "codex-cli 0.172.0+mac.7" });
		assert.equal(result.status, 0, result.stderr);
	});

	for (const defaultBackend of ["claude", "codex"] as const) {
		test(`setup registers both signed-in CLIs with ${defaultBackend} as default`, async (t) => {
			const mac = fakeMac(t);
			const codexDirectory = join(mac.home, "Codex & tools");
			mkdirSync(codexDirectory, { mode: 0o700 });
			const result = await mac.runCodex({
				defaultBackend,
				codexDirectory,
			});
			assert.equal(result.status, 0, result.stderr);
			const codex =
				defaultBackend === "claude" ? join(mac.bin, "codex") : mac.codex;
			const entries = {
				claude: { backend: "claude", binary: mac.claude },
				codex: { backend: "codex", binary: codex },
			};
			assert.deepEqual(await readDocLinkConfig(mac.config), {
				engine,
				credential: firstCredential,
				default_backend: defaultBackend,
				backends: [
					entries[defaultBackend],
					entries[defaultBackend === "claude" ? "codex" : "claude"],
				],
				codex_home: codexDirectory,
			});
			const plist = readFileSync(mac.agent, "utf8");
			assert.match(
				plist,
				/<key>CODEX_HOME<\/key>\s*<string>[^<]+\/Codex &amp; tools<\/string>/,
			);
			assert.ok(plist.includes(`<string>${mac.env.PATH}</string>`));
		});
	}

	for (const home of ["unset", "missing", "personal"] as const) {
		for (const defaultBackend of ["claude", "codex"] as const) {
			test(`Codex stays unstarted during ${defaultBackend} setup when its home is ${home}`, async (t) => {
				const mac = fakeMac(t);
				const personal = join(mac.home, ".codex");
				mkdirSync(personal, { mode: 0o700 });
				const homes = {
					unset: null,
					missing: join(mac.home, "missing"),
					personal,
				};
				const result = await mac.runCodex({
					defaultBackend,
					codexDirectory: homes[home],
				});
				assert.doesNotMatch(
					readFileSync(mac.commands, "utf8"),
					/^codex app-server$/m,
				);
				if (defaultBackend === "codex") {
					assert.equal(result.status, 1);
					assert.match(result.stderr, /dedicated Codex home/);
					assert.throws(() => statSync(mac.config), { code: "ENOENT" });
				} else {
					assert.equal(result.status, 0, result.stderr);
					assert.partialDeepStrictEqual(await readDocLinkConfig(mac.config), {
						backends: [{ backend: "claude", binary: mac.claude }],
					});
				}
			});
		}
	}

	test("switching to Claude from a fresh shell keeps the saved custom Codex home", async (t) => {
		const mac = fakeMac(t);
		const codexDirectory = join(mac.home, "Codex & tools");
		mkdirSync(codexDirectory, { mode: 0o700 });
		assert.equal((await mac.runCodex({ codexDirectory })).status, 0);
		const result = await mac.run();
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(await readDocLinkConfig(mac.config), {
			engine,
			credential: firstCredential,
			default_backend: "claude",
			backends: [
				{ backend: "claude", binary: mac.claude },
				{ backend: "codex", binary: mac.codex },
			],
			codex_home: codexDirectory,
		});
	});

	test("Codex setup switches a running Doc link on the first try while launchd removes the old job", async (t) => {
		const mac = fakeMac(t, { bootout: "delayed" });
		assert.equal((await mac.run()).status, 0);
		const result = await mac.runCodex({ input: "" });
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.stdout.trim(), "Doc link is ready.");
		const config = await readDocLinkConfig(mac.config);
		assert.ok("default_backend" in config);
		assert.equal(config.default_backend, "codex");
		assert.ok(statSync(mac.loaded).isFile());
	});

	test("refresh reloads the saved link without changing its private configuration or probing the CLIs", async (t) => {
		const mac = fakeMac(t, { bootout: "delayed" });
		assert.equal((await mac.runCodex()).status, 0);
		const config = readFileSync(mac.config);
		const agent = readFileSync(mac.agent);
		writeFileSync(mac.commands, "");
		const result = await mac.run("", {
			args: ["--refresh"],
			polls: [[firstCredential, 204, engine]],
			codexDirectory: join(mac.home, "Unrelated Codex home"),
		});
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(readFileSync(mac.config), config);
		assert.deepEqual(readFileSync(mac.loaded), agent);
		const commands = readFileSync(mac.commands, "utf8");
		assert.match(
			commands,
			/engine credential checked\n[\s\S]*launchctl bootout[\s\S]*launchctl bootstrap/,
		);
		assert.doesNotMatch(commands, /^(claude|codex|curl) /m);
		assert.ok(
			![commands, result.stdout, result.stderr]
				.join("\n")
				.includes(firstCredential),
		);
	});

	test("refresh of a revoked link leaves the saved setup alone so the partner can rerun setup", async (t) => {
		const mac = fakeMac(t);
		assert.equal((await mac.run()).status, 0);
		const config = readFileSync(mac.config);
		writeFileSync(mac.commands, "");
		const result = await mac.run("", {
			args: ["--refresh"],
			polls: [[firstCredential, 401, engine]],
		});
		assert.equal(result.status, 1);
		assert.match(result.stderr, /Run Doc link setup with a valid link code/);
		assert.ok(!result.stderr.includes(firstCredential));
		assert.deepEqual(readFileSync(mac.config), config);
		assert.doesNotMatch(
			readFileSync(mac.commands, "utf8"),
			/bootstrap|bootout/,
		);
	});

	test("refresh restores the saved link when launch fails and the engine returns 503", async (t) => {
		const mac = fakeMac(t);
		assert.equal((await mac.run()).status, 0);
		const config = readFileSync(mac.config);
		const agent = `${readFileSync(mac.agent, "utf8")}\n`;
		writeFileSync(mac.agent, agent);
		mac.rejectBootstrap(true);

		const result = await mac.run("", {
			args: ["--refresh"],
			polls: [
				[firstCredential, 204, engine],
				[firstCredential, 503, engine],
			],
		});

		assert.equal(result.status, 1);
		assert.match(result.stderr, /Could not start Doc link/);
		assert.deepEqual(readFileSync(mac.config), config);
		assert.equal(readFileSync(mac.agent, "utf8"), agent);
		assert.equal(readFileSync(mac.loaded, "utf8"), agent);
	});

	test("setup leaves the files alone if launchd cannot remove the old job", async (t) => {
		const mac = fakeMac(t, { bootout: "stuck" });
		assert.equal((await mac.run()).status, 0);
		const config = readFileSync(mac.config, "utf8");
		const agent = readFileSync(mac.agent, "utf8");
		const result = await mac.runCodex();
		assert.equal(result.status, 1, result.stderr);
		assert.match(result.stderr, /Could not stop the existing Doc link/);
		assert.equal(readFileSync(mac.config, "utf8"), config);
		assert.equal(readFileSync(mac.agent, "utf8"), agent);
		assert.equal(
			readFileSync(mac.commands, "utf8").match(/launchctl bootstrap/g)?.length,
			1,
		);
	});

	test("a rejected new launch restores both files and reloads the working job after delayed removal", async (t) => {
		const mac = fakeMac(t, { bootout: "delayed", registerRejectedJob: true });
		assert.equal((await mac.run()).status, 0);
		const config = readFileSync(mac.config, "utf8");
		const agent = readFileSync(mac.agent, "utf8");
		mac.rejectBootstrap(true);
		const result = await mac.runCodex();
		assert.equal(result.status, 1);
		assert.match(result.stderr, /Could not start Doc link/);
		assert.equal(readFileSync(mac.config, "utf8"), config);
		assert.equal(readFileSync(mac.agent, "utf8"), agent);
		assert.equal(readFileSync(mac.loaded, "utf8"), agent);
	});

	test("a failed switch leaves Doc signed out when the old credential is revoked", async (t) => {
		const mac = fakeMac(t);
		assert.equal((await mac.runCodex()).status, 0);
		const agent = readFileSync(mac.agent, "utf8");
		mac.rejectBootstrap(true);

		const result = await mac.run(secondCredential, {
			polls: [
				[firstCredential, 204],
				[firstCredential, 401],
			],
		});

		assert.equal(result.status, 1);
		assert.match(result.stderr, /Setup didn't finish; run it again/);
		for (const path of [mac.config, mac.loaded])
			assert.throws(() => statSync(path), { code: "ENOENT" });
		assert.equal(readFileSync(mac.agent, "utf8"), agent);
	});

	test("switching a legacy Codex link preserves the home saved only in launchd", async (t) => {
		const mac = fakeMac(t);
		const codexDirectory = join(mac.home, "Codex & tools");
		mkdirSync(codexDirectory, { mode: 0o700 });
		assert.equal((await mac.runCodex({ codexDirectory })).status, 0);
		writeFileSync(
			mac.config,
			JSON.stringify({
				engine,
				backend: "codex",
				binary: mac.codex,
				credential: firstCredential,
			}),
		);

		const result = await mac.run();

		assert.equal(result.status, 0, result.stderr);
		const config = await readDocLinkConfig(mac.config);
		assert.ok("backends" in config);
		assert.deepEqual(config.backends, [
			{ backend: "claude", binary: mac.claude },
			{ backend: "codex", binary: mac.codex },
		]);
		assert.equal(config.codex_home, codexDirectory);
		assert.match(
			readFileSync(mac.agent, "utf8"),
			/<key>CODEX_HOME<\/key>\s*<string>[^<]+Codex &amp; tools<\/string>/,
		);
	});

	test("a rejected first launch removes both new files", async (t) => {
		const mac = fakeMac(t);
		mac.rejectBootstrap();
		const result = await mac.runCodex();
		assert.equal(result.status, 1);
		for (const path of [mac.config, mac.agent, mac.loaded])
			assert.throws(() => statSync(path), { code: "ENOENT" });
	});

	test("an overlapping setup exits before touching the holder's snapshot or job", async (t) => {
		const mac = fakeMac(t);
		assert.equal((await mac.run()).status, 0);
		const config = readFileSync(mac.config, "utf8");
		const agent = readFileSync(mac.agent, "utf8");
		const first = mac.start(secondCredential, {
			args: ["https://other-engine.example.test"],
			pauseAtPoll: true,
		});
		await Promise.race([
			once(first.child, "message"),
			first.done.then(({ stderr }) =>
				assert.fail(`Setup exited before its validation poll. ${stderr}`),
			),
		]);
		const before = readFileSync(mac.commands, "utf8");
		try {
			const second = await mac.run(secondCredential);
			assert.equal(second.status, 1, second.stderr);
			assert.equal(
				second.stderr.trim(),
				"Doc setup is already running on this Mac",
			);
			assert.equal(readFileSync(mac.commands, "utf8"), before);
			assert.equal(readFileSync(mac.config, "utf8"), config);
			assert.equal(readFileSync(mac.agent, "utf8"), agent);
			assert.ok(statSync(mac.loaded).isFile());
			mac.rejectBootstrap(true);
		} finally {
			first.child.send("continue");
		}
		const result = await first.done;
		assert.equal(result.status, 1, result.stderr);
		assert.match(result.stderr, /Could not start Doc link/);
		assert.equal(readFileSync(mac.config, "utf8"), config);
		assert.equal(readFileSync(mac.agent, "utf8"), agent);
		assert.ok(statSync(mac.loaded).isFile());
		assert.throws(() => statSync(join(mac.home, ".doctorcre-doc-setup.lock")), {
			code: "ENOENT",
		});
	});

	test("setup takes over a lock whose installer process has exited", async (t) => {
		const mac = fakeMac(t);
		const exited = spawnSync(process.execPath, ["--version"]);
		assert.equal(exited.status, 0);
		assert.ok(exited.pid > 0);
		const lock = join(mac.home, ".doctorcre-doc-setup.lock");
		mkdirSync(lock);
		writeFileSync(join(lock, `${exited.pid}-0000`), "");
		const result = await mac.run();
		assert.equal(result.status, 0, result.stderr);
		assert.ok(statSync(mac.loaded).isFile());
		assert.throws(() => statSync(lock), { code: "ENOENT" });
	});

	test("Claude setup skips an optional signed-out Codex", async (t) => {
		const mac = fakeMac(t);
		const result = await mac.runCodex({
			defaultBackend: "claude",
			signedIn: false,
		});
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(await readDocLinkConfig(mac.config), {
			engine,
			credential: firstCredential,
			default_backend: "claude",
			backends: [{ backend: "claude", binary: mac.claude }],
			codex_home: mac.docCodexHome,
		});
	});

	for (const { name, options, message, expectedCommands } of [
		{
			name: "with an older CLI version",
			options: { version: "codex-cli 0.171.0" },
			message: /Codex CLI 0\.172\.0 or newer/,
			expectedCommands: "codex --version\n",
		},
		{
			name: "when signed out",
			options: { signedIn: false },
			message:
				/CODEX_HOME=.*codex.* login -c 'cli_auth_credentials_store="auto"'/,
			expectedCommands: "codex --version\ncodex login\n",
		},
		{
			name: "with a team plan",
			options: { plan: "team" },
			message: /personal ChatGPT plan/,
			expectedCommands: "codex --version\ncodex login\ncodex app-server\n",
		},
	]) {
		test(`Codex setup refuses ${name}`, async (t) => {
			const mac = fakeMac(t);
			const result = await mac.runCodex(options);
			assert.equal(result.status, 1, result.stderr);
			assert.match(result.stderr, message);
			assert.equal(
				readFileSync(mac.commands, "utf8").replace(
					/^launchctl print [^\n]*\n/,
					"",
				),
				expectedCommands,
			);
			assert.throws(() => statSync(mac.config), { code: "ENOENT" });
		});
	}

	test("the setup command forwards the Codex flag and absolute path intact", (t) => {
		const mac = fakeMac(t);
		writeFileSync(
			join(mac.bin, "node"),
			`#!/bin/sh
if [ "$1" = --version ]; then
	printf '%s\n' v26.0.0
	exit 0
fi
printf '%s\n' "$@"
`,
			{ mode: 0o700 },
		);
		const args = ["--codex", mac.codex, engine];
		const result = spawnSync("/bin/bash", [wrapper, ...args], {
			env: mac.env,
			encoding: "utf8",
		});
		assert.equal(result.status, 0, result.stderr);
		assert.equal(
			result.stdout,
			[fileURLToPath(installer), ...args, ""].join("\n"),
		);
	});

	test("first setup installs official Claude Code and loads Doc link from private config", async (t) => {
		const mac = fakeMac(t, { installed: false });
		const result = await mac.run();
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.stdout.trim(), "Doc link is ready.");
		assert.equal(statSync(mac.config).mode & 0o777, 0o600);
		assert.deepEqual(await readDocLinkConfig(mac.config), {
			engine,
			credential: firstCredential,
			default_backend: "claude",
			backends: [{ backend: "claude", binary: mac.claude }],
		});
		const plist = readFileSync(mac.agent, "utf8");
		assert.ok(plist.includes(process.execPath));
		assert.ok(plist.includes("Home &amp; files"));
		assert.ok(plist.includes("doc-link.ts"));
		assert.ok(plist.includes("link.json"));
		assert.ok(plist.includes("link.log"));
		const commands = readFileSync(mac.commands, "utf8");
		assert.match(commands, /curl .* https:\/\/claude\.ai\/install\.sh/);
		assert.match(
			commands,
			/engine credential checked\n[\s\S]*launchctl bootstrap gui\/\d+/,
		);
		assert.doesNotMatch(commands, /launchctl bootout/);
	});

	test("rerun prompts for a new credential when the engine refuses the saved one", async (t) => {
		const mac = fakeMac(t);
		assert.equal((await mac.run()).status, 0);
		const result = await mac.run(secondCredential, {
			polls: [
				[firstCredential, 401],
				[secondCredential, 204],
			],
		});
		assert.equal(result.status, 0, result.stderr);
		assert.equal(
			(await readDocLinkConfig(mac.config)).credential,
			secondCredential,
		);
		const commands = readFileSync(mac.commands, "utf8");
		assert.doesNotMatch(commands, /curl/);
		assert.match(
			commands,
			/launchctl bootout gui\/\d+\/com\.doctorcre\.doc-link\n[\s\S]*launchctl bootstrap/,
		);
		assert.equal(commands.match(/launchctl bootstrap/g)?.length, 2);
	});

	test("setup chooses, preserves and clears the linked Mac's local folder", async (t) => {
		const mac = fakeMac(t);
		const root = join(mac.home, "Example Synced Folder");
		const alias = join(mac.home, "Example Alias");
		mkdirSync(root);
		symlinkSync(root, alias);
		const select = await mac.run(firstCredential, {
			args: ["--local-folder", alias, engine],
		});
		assert.equal(select.status, 0, select.stderr);
		const { local_folder: chosen } = await readDocLinkConfig(mac.config);
		assert.ok(chosen);
		assert.equal(chosen.canonical_root, realpathSync(root));
		assert.equal((await mac.run("")).status, 0);
		assert.deepEqual(
			(await readDocLinkConfig(mac.config)).local_folder,
			chosen,
		);
		assert.equal(
			(await mac.run("", { args: ["--clear-local-folder", engine] })).status,
			0,
		);
		assert.equal((await readDocLinkConfig(mac.config)).local_folder, null);
	});

	test("switching to Codex keeps a verified legacy credential with no new input", async (t) => {
		const mac = fakeMac(t);
		assert.equal((await mac.run()).status, 0);
		writeFileSync(
			mac.config,
			JSON.stringify({
				engine: `${engine}/`,
				claude: mac.claude,
				credential: firstCredential,
			}),
		);
		const result = await mac.runCodex({
			input: "",
			polls: [[firstCredential, 204]],
		});
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(await readDocLinkConfig(mac.config), {
			engine,
			credential: firstCredential,
			default_backend: "codex",
			codex_home: mac.docCodexHome,
			backends: [
				{ backend: "codex", binary: mac.codex },
				{ backend: "claude", binary: mac.claude },
			],
		});
	});

	for (const unavailableOrigin of [undefined, engine]) {
		test(
			unavailableOrigin
				? "setup links to the new origin while the saved origin returns 503"
				: "setup asks for a new credential when linking to a different engine origin",
			async (t) => {
				const mac = fakeMac(t);
				assert.equal((await mac.run()).status, 0);
				const otherEngine = "https://other-engine.example.test";
				const result = await mac.run(secondCredential, {
					args: [otherEngine],
					...(unavailableOrigin && { unavailableOrigin }),
					polls: [[secondCredential, 204, otherEngine]],
				});
				assert.equal(result.status, 0, result.stderr);
				assert.doesNotMatch(
					readFileSync(mac.commands, "utf8"),
					/unavailable origin contacted/,
				);
				assert.deepEqual(await readDocLinkConfig(mac.config), {
					engine: otherEngine,
					credential: secondCredential,
					default_backend: "claude",
					backends: [{ backend: "claude", binary: mac.claude }],
				});
			},
		);
	}

	test("setup keeps the saved credential when the engine is unavailable", async (t) => {
		const mac = fakeMac(t);
		assert.equal((await mac.run()).status, 0);
		const before = readFileSync(mac.config, "utf8");
		const result = await mac.run("", { polls: [[firstCredential, 503]] });
		assert.equal(result.status, 1);
		assert.match(result.stderr, /HTTP 503/);
		assert.equal(readFileSync(mac.config, "utf8"), before);
	});

	test("the setup command tells the partner to install Node 26 when it is missing or older", (t) => {
		const mac = fakeMac(t);
		const args = [wrapper, engine];
		const options = {
			env: { ...mac.env, PATH: mac.bin },
			encoding: "utf8",
		} as const;
		for (const version of [undefined, "v25.0.0"]) {
			if (version)
				writeFileSync(
					join(mac.bin, "node"),
					`#!/bin/sh\nprintf '%s\\n' '${version}'\n`,
					{ mode: 0o700 },
				);
			const result = spawnSync("/bin/bash", args, options);
			assert.equal(result.status, 1);
			assert.match(result.stderr, /Install Node\.js 26/);
		}
		assert.equal(readFileSync(mac.commands, "utf8"), "");
	});

	test("the setup command requires macOS", (t) => {
		const mac = fakeMac(t);
		writeFileSync(join(mac.bin, "uname"), "#!/bin/sh\nprintf '%s\\n' Linux\n");
		const result = spawnSync("/bin/bash", [wrapper, engine], {
			env: mac.env,
			encoding: "utf8",
		});
		assert.equal(result.status, 1);
		assert.match(result.stderr, /requires macOS/);
	});

	test("the setup command finds the installer with CDPATH set", (t) => {
		const mac = fakeMac(t);
		writeFileSync(
			join(mac.bin, "node"),
			`#!/bin/sh
if [ "$1" = "--version" ]; then
	printf '%s\\n' v26.0.0
	exit 0
fi
[ "$#" -eq 2 ] && [ "$1" = ${JSON.stringify(fileURLToPath(installer))} ] &&
	[ "$2" = ${JSON.stringify(engine)} ] && printf '%s\\n' 'Installer reached.'
`,
			{ mode: 0o700 },
		);
		const result = spawnSync(
			"/bin/bash",
			["scripts/install-doc-link.sh", engine],
			{
				env: { ...mac.env, CDPATH: "." },
				encoding: "utf8",
			},
		);
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.stdout.trim(), "Installer reached.");
	});

	test("setup tells a signed-out partner how to sign in and does not load the job", async (t) => {
		const mac = fakeMac(t, { signedIn: false });
		const result = await mac.run();
		assert.equal(result.status, 1);
		assert.match(result.stderr, /Run claude and sign in/);
		assert.doesNotMatch(
			readFileSync(mac.commands, "utf8"),
			/launchctl bootstrap/,
		);
	});

	test("managed Claude settings allow Claude chat setup", async (t) => {
		const mac = fakeMac(t, { installed: false });
		mkdirSync(join(mac.home, ".claude"));
		writeFileSync(join(mac.home, ".claude", "remote-settings.json"), "{}");
		const result = await mac.run();
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.stdout.trim(), "Doc link is ready.");
	});

	for (const subscriptionType of ["team", "enterprise"]) {
		test(`setup refuses a ${subscriptionType} login even without a managed settings cache`, async (t) => {
			const mac = fakeMac(t, { subscriptionType });
			const result = await mac.run();
			assert.equal(result.status, 1, result.stderr);
			assert.match(result.stderr, /Doc needs your own Claude plan/);
			assert.doesNotMatch(
				readFileSync(mac.commands, "utf8"),
				/launchctl (?:bootout|bootstrap)|engine/,
			);
		});
	}

	test("Doc link offers neither kind without a verified Claude subscription", async (t) => {
		const mac = fakeMac(t, { subscriptionType: null });
		const errors = t.mock.method(console, "error", () => {});
		const polls: Headers[] = [];
		await runDocLink(
			{ engine, claude: mac.claude, credential: firstCredential },
			{
				fetch: async (_url, init) => {
					polls.push(new Headers(init?.headers));
					return new Response(null, { status: 401 });
				},
				now: () => 0,
				wait: async () => {
					assert.fail("Doc should stop after a refused poll");
				},
			},
		);
		assert.equal(polls.length, 1);
		assert.equal(polls[0]?.get("Doc-Link-Work"), null);
		assert.deepEqual(
			JSON.parse(polls[0]?.get("Doc-Link-Work-Readiness") ?? ""),
			{
				chat: "signed_out",
				mail: "signed_out",
			},
		);
		assert.deepEqual(
			errors.mock.calls.map((call) => call.arguments[0]).sort(),
			[
				"Doc chat: Doc needs your own Claude plan.",
				"Doc mail: Doc needs your own Claude plan.",
			],
		);
	});

	for (const engineStatus of [401, 403]) {
		test(`setup reports a refused Doc link code on ${engineStatus} before loading the job`, async (t) => {
			const mac = fakeMac(t, { engineStatus });
			const result = await mac.run();
			assert.equal(result.status, 1, result.stderr);
			assert.equal(result.stdout, "");
			assert.equal(
				result.stderr.trim(),
				"The Doc link code was refused. Make a new one in the app and run this again.",
			);
			const commands = readFileSync(mac.commands, "utf8");
			assert.match(commands, /engine credential checked/);
			assert.doesNotMatch(commands, /launchctl bootstrap/);
			assert.throws(() => statSync(mac.config), { code: "ENOENT" });
			assert.ok(!result.stderr.includes(firstCredential));
		});
	}

	test("setup keeps credentials out of child arguments, output and the LaunchAgent", async (t) => {
		const mac = fakeMac(t);
		const result = await mac.run();
		assert.equal(result.status, 0, result.stderr);
		for (const output of [
			result.stdout,
			result.stderr,
			readFileSync(mac.commands, "utf8"),
			readFileSync(mac.agent, "utf8"),
		]) {
			assert.ok(!output.includes(firstCredential));
		}
		const invalid = await mac.run(`invalid-${firstCredential}`, {
			polls: [[firstCredential, 401]],
		});
		assert.equal(invalid.status, 1);
		assert.match(invalid.stderr, /Setup didn't finish; run it again/);
		assert.ok(!invalid.stderr.includes(firstCredential));
	});
});
