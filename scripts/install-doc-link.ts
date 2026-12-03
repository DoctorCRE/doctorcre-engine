import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
	access,
	chmod,
	lstat,
	mkdir,
	mkdtempDisposable,
	open,
	readdir,
	readFile,
	rename,
	rmdir,
	stat,
	unlink,
	writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, URL } from "node:url";
import type { DocLocalFolder } from "../engine/doc-file-binding.ts";
import { chooseDocLocalFolder } from "./doc-file-write.ts";
import {
	configuredBackends,
	docLinkConfigSchema,
	docLinkEngineSchema,
	postDocLink,
	type RegisteredBackend,
	readDocLinkConfigFile,
} from "./doc-link.ts";
import {
	checkCodexSignIn,
	codexHomeIssue,
	codexVersion,
	ownClaudePlanMessage,
	signInStatus,
} from "./doc-link-backends.ts";

const label = "com.doctorcre.doc-link";
const launchctlServiceNotFound = 113;

class SetupError extends Error {}

type Setup =
	| { kind: "claude"; origin: string }
	| { kind: "codex"; origin: string; binary: string };
type Wait = (milliseconds: number) => Promise<void>;

function parseSetup(args: readonly string[]): Setup {
	const [first, binary, origin] = args;
	if (args.length === 3 && first === "--codex" && binary && origin) {
		if (!isAbsolute(binary))
			throw new SetupError("Pass the absolute path to Codex after --codex.");
		return { kind: "codex", origin, binary };
	}
	if (args.length === 1 && first && first !== "--codex")
		return { kind: "claude", origin: first };
	throw new SetupError(
		"Run bash scripts/install-doc-link.sh with the HTTPS engine origin. For Codex, put --codex and its absolute path before the origin.",
	);
}

function findOnPath(name: RegisteredBackend["backend"]) {
	const lookup = spawnSync(
		"/bin/bash",
		["-c", 'type -P -- "$1"', "bash", name],
		{
			encoding: "utf8",
		},
	);
	const path = lookup.stdout?.trim();
	return lookup.status === 0 && path ? resolve(path) : undefined;
}

async function findClaude() {
	// Keep Anthropic's launcher path so native updates can move its symlink.
	const nativeLauncher = join(homedir(), ".local/bin/claude");
	const nativeFile = await stat(nativeLauncher).catch(() => undefined);
	if (
		nativeFile?.isFile() &&
		(await access(nativeLauncher, constants.X_OK).then(
			() => true,
			() => false,
		))
	) {
		return nativeLauncher;
	}
	return findOnPath("claude");
}

async function installClaude() {
	const download = spawnSync(
		"curl",
		[
			"--disable",
			"-fsSL",
			"--connect-timeout",
			"15",
			"--max-time",
			"120",
			"--proto",
			"=https",
			"--proto-redir",
			"=https",
			"https://claude.ai/install.sh",
		],
		{ timeout: 120_000 },
	);
	if (download.status !== 0)
		throw new SetupError(
			"Could not download Claude Code. Check your connection and run setup again.",
		);
	if (
		spawnSync("/bin/bash", ["-s"], {
			input: download.stdout,
			timeout: 300_000,
		}).status !== 0
	)
		throw new SetupError(
			"Claude Code installation failed. Follow the setup instructions at code.claude.com and run setup again.",
		);
	const claude = await findClaude();
	if (!claude)
		throw new SetupError(
			"Could not find Claude Code. Add claude to your PATH and run setup again.",
		);
	return claude;
}

async function readCredential() {
	const terminal = Boolean(process.stdin.isTTY);
	// Terminal readline uses raw mode and has no output stream to echo input.
	const lines = createInterface({ input: process.stdin, terminal });
	try {
		if (terminal)
			process.stderr.write(
				"Paste your Doc link credential and press Return (hidden). ",
			);
		for await (const line of lines) return line;
	} finally {
		lines.close();
		if (terminal) process.stderr.write("\n");
	}
}

async function replaceFile(
	path: string,
	contents: string | Buffer,
	mode = 0o600,
) {
	await using directory = await mkdtempDisposable(
		join(dirname(path), ".doc-link-"),
	);
	const pending = join(directory.path, "pending");
	await writeFile(pending, contents, { mode: 0o600, flag: "wx" });
	if (mode !== 0o600) await chmod(pending, mode);
	await rename(pending, path);
}

async function renderLaunchAgent(
	config: string,
	log: string,
	codexDirectory: string | undefined,
) {
	const template = await readFile(
		new URL(`./launchd/${label}.plist`, import.meta.url),
		"utf8",
	);
	const paths: Record<string, string> = {
		__NODE_PATH__: process.execPath,
		__DOC_LINK_SCRIPT_PATH__: fileURLToPath(
			new URL("./doc-link.ts", import.meta.url),
		),
		__DOC_LINK_CONFIG_PATH__: config,
		__DOC_LINK_ERROR_LOG_PATH__: log,
		__DOC_LINK_PATH__: process.env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin",
		__CODEX_HOME__: codexDirectory ?? "",
	};
	return template.replace(/__[A-Z_]+__/g, (token) =>
		(paths[token] ?? token)
			.replaceAll("&", "&amp;")
			.replaceAll("<", "&lt;")
			.replaceAll(">", "&gt;"),
	);
}

function launchctl(...args: string[]) {
	return spawnSync("launchctl", args, { stdio: "ignore" }).status;
}

async function stopLaunchAgent(service: string, wait: Wait) {
	const bootoutRequested = launchctl("bootout", service) === 0;
	// launchd can hold the service label after bootout returns.
	for (let remaining = 40; ; remaining--) {
		const status = launchctl("print", service);
		if (status === launchctlServiceNotFound) return true;
		if (status !== 0 || !bootoutRequested || remaining === 0) return false;
		await wait(250);
	}
}

function ignoreMissing(error: unknown): undefined {
	if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
		throw error;
	return undefined;
}

function isLockConflict(error: unknown) {
	return (
		error instanceof Error &&
		"code" in error &&
		(error.code === "EEXIST" || error.code === "ENOTEMPTY")
	);
}

function pidIsAlive(pid: number) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ESRCH")
			return false;
		return true;
	}
}

async function clearDeadHolder(path: string) {
	const holders = (await readdir(path).catch(ignoreMissing)) ?? [];
	const [holder] = holders;
	if (!holder) return;
	const pid = Number(/^(\d+)-[\da-f-]+$/.exec(holder)?.[1]);
	if (
		holders.length !== 1 ||
		!Number.isInteger(pid) ||
		pid <= 0 ||
		pidIsAlive(pid)
	)
		throw new SetupError("Doc setup is already running on this Mac");
	await unlink(join(path, holder)).catch(ignoreMissing);
}

async function takeSetupLock() {
	const path = join(homedir(), ".doctorcre-doc-setup.lock");
	await clearDeadHolder(path);
	await using staged = await mkdtempDisposable(
		join(homedir(), ".doctorcre-doc-setup-"),
	);
	const holder = `${process.pid}-${randomUUID()}`;
	await writeFile(join(staged.path, holder), "", { mode: 0o600, flag: "wx" });
	// Publish a nonempty directory atomically so its PID is visible from the start.
	for (;;) {
		try {
			await rename(staged.path, path);
			break;
		} catch (error) {
			if (!isLockConflict(error)) throw error;
			await clearDeadHolder(path);
		}
	}
	return {
		async [Symbol.asyncDispose]() {
			await unlink(join(path, holder)).catch(ignoreMissing);
			await rmdir(path).catch((error: unknown) => {
				if (!isLockConflict(error)) ignoreMissing(error);
			});
		},
	};
}

async function readAgent(path: string) {
	await using file = await open(
		path,
		constants.O_RDONLY | constants.O_NONBLOCK,
	);
	const info = await file.stat();
	if (!info.isFile()) throw new Error("Doc needs a regular LaunchAgent file.");
	return { contents: await file.readFile(), mode: info.mode & 0o777 };
}

async function verifiesCredential(config: Parameters<typeof postDocLink>[0]) {
	// A poll without readiness verifies the credential without claiming work.
	const poll = await postDocLink(config, "claim");
	if (poll?.status === 401 || poll?.status === 403) return false;
	if (!poll)
		throw new SetupError(
			"Could not reach the engine. Check your internet connection and the HTTPS engine origin, then run setup again.",
		);
	if (poll.status !== 204)
		throw new SetupError(
			`The engine could not verify the Doc link code (HTTP ${poll.status}). Check the engine origin and try again.`,
		);
	return true;
}

async function readSetup(plutil: string, engine?: string) {
	const library = join(homedir(), "Library");
	const support = join(library, "Application Support", "DoctorCRE Doc");
	const agents = join(library, "LaunchAgents");
	const configPath = join(support, "link.json");
	const agentPath = join(agents, `${label}.plist`);
	const domain = `gui/${process.getuid?.()}`;
	const service = `${domain}/${label}`;
	const wasRunning = launchctl("print", service) === 0;
	const [stored, agent] = await Promise.all([
		readDocLinkConfigFile(configPath).catch(ignoreMissing),
		readAgent(agentPath).catch(ignoreMissing),
	]);
	const config = stored?.config;
	const previousCredential =
		config &&
		(!engine || new URL(config.engine).origin === new URL(engine).origin)
			? { config, accepted: await verifiesCredential(config) }
			: undefined;
	const plistHome =
		agent &&
		spawnSync(
			plutil,
			[
				"-extract",
				"EnvironmentVariables.CODEX_HOME",
				"raw",
				"-o",
				"-",
				"--",
				"-",
			],
			{ input: agent.contents, encoding: "utf8" },
		);
	const agentHome =
		plistHome?.status === 0
			? plistHome.stdout.replace(/\r?\n$/, "")
			: undefined;
	const configHome =
		config && "backends" in config ? config.codex_home : undefined;
	const customHome =
		(engine && process.env.CODEX_HOME) || agentHome || configHome;
	return {
		support,
		agents,
		configPath,
		agentPath,
		domain,
		service,
		wasRunning,
		stored,
		agent,
		config,
		previousCredential,
		codexDirectory: customHome ? resolve(customHome) : undefined,
	};
}

async function restoreFile(
	path: string,
	file: { contents: Buffer; mode: number } | undefined,
) {
	if (file) await replaceFile(path, file.contents, file.mode);
	else await unlink(path).catch(ignoreMissing);
}

async function restoreSetup(
	snapshot: Awaited<ReturnType<typeof readSetup>>,
	changed: boolean,
	wait: Wait,
) {
	// A code can be revoked while the partner enters its replacement.
	const previous = snapshot.previousCredential;
	const signedOut =
		previous &&
		(!previous.accepted ||
			(await verifiesCredential(previous.config).catch(() => undefined)) ===
				false);
	if (!changed && !signedOut) return;

	const stopped = await stopLaunchAgent(snapshot.service, wait);
	const restored = await Promise.allSettled([
		restoreFile(snapshot.agentPath, snapshot.agent),
		restoreFile(snapshot.configPath, signedOut ? undefined : snapshot.stored),
	]);
	if (
		!stopped ||
		restored.some(({ status }) => status === "rejected") ||
		(!signedOut &&
			snapshot.wasRunning &&
			launchctl("bootstrap", snapshot.domain, snapshot.agentPath) !== 0)
	)
		throw new SetupError(
			"Could not restore Doc link. Check your Library folder and run setup again.",
		);
	if (signedOut) throw new SetupError("Setup didn't finish; run it again.");
}

async function prepareClaude(
	recorded: string | undefined,
): Promise<RegisteredBackend> {
	const previous =
		recorded &&
		(await access(recorded, constants.X_OK).then(
			() => recorded,
			() => undefined,
		));
	const claude = (await findClaude()) ?? previous ?? (await installClaude());
	const status = await signInStatus(claude);
	if (status === "signed_out")
		throw new SetupError(
			"Run claude and sign in with your Claude subscription, then run setup again. Try ~/.local/bin/claude if needed.",
		);
	if (status === "personal_plan_required")
		throw new SetupError(ownClaudePlanMessage);
	if (status !== "ready")
		throw new SetupError(
			"Could not check Claude Code sign-in. Run claude to check your sign-in, then run setup again.",
		);
	return { backend: "claude", binary: claude };
}

async function prepareCodex(
	binary: string,
	home: string | undefined,
): Promise<RegisteredBackend> {
	const status = await checkCodexSignIn(binary, home);
	if (!home || status === "invalid_home") throw new SetupError(codexHomeIssue);
	if (status === "wrong_version")
		throw new SetupError(
			`Pass the absolute path to Codex CLI ${codexVersion} or newer after --codex.`,
		);
	if (status === "personal_plan_required")
		throw new SetupError("Switch Codex to your personal ChatGPT plan.");
	if (status !== "ready") {
		const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
		const command = `CODEX_HOME=${quote(home)} ${quote(binary)} login`;
		const store = `-c 'cli_auth_credentials_store="auto"'`;
		throw new SetupError(
			status === "signed_out"
				? `Sign in with your personal ChatGPT plan.\n${command} ${store}`
				: `Check your Codex sign-in with this command.\n${command} status ${store}`,
		);
	}
	return { backend: "codex", binary };
}

async function discoverBackend(
	name: RegisteredBackend["backend"],
	paths: (string | undefined)[],
	home: string | undefined,
): Promise<RegisteredBackend | undefined> {
	for (const binary of new Set(paths)) {
		if (!binary) continue;
		const status =
			name === "codex"
				? await checkCodexSignIn(binary, home)
				: await signInStatus(binary);
		if (status === "ready") return { backend: name, binary };
	}
}

async function setupConfig(
	setup: Setup,
	engine: string,
	snapshot: Awaited<ReturnType<typeof readSetup>>,
	localFolder: DocLocalFolder | null | undefined,
) {
	const { codexDirectory } = snapshot;
	const registrations = snapshot.config
		? configuredBackends(snapshot.config)
		: [];
	const recorded = (name: RegisteredBackend["backend"]) =>
		registrations.find(({ backend }) => backend === name)?.binary;

	const selected =
		setup.kind === "codex"
			? await prepareCodex(setup.binary, codexDirectory)
			: await prepareClaude(recorded("claude"));
	const other =
		setup.kind === "codex"
			? await discoverBackend(
					"claude",
					[await findClaude(), recorded("claude")],
					codexDirectory,
				)
			: await discoverBackend(
					"codex",
					[findOnPath("codex"), recorded("codex")],
					codexDirectory,
				);
	const registered = other ? [selected, other] : [selected];

	checkLaunchDomain(snapshot.domain);
	const previous = snapshot.previousCredential;
	const cached = previous?.accepted ? previous.config.credential : undefined;
	const config = docLinkConfigSchema.safeParse({
		engine,
		default_backend: selected.backend,
		backends: registered,
		...(codexDirectory && { codex_home: codexDirectory }),
		credential: cached ?? (await readCredential()),
		local_folder:
			localFolder !== undefined
				? localFolder
				: previous?.accepted
					? previous.config.local_folder
					: undefined,
	});
	if (!config.success)
		throw new SetupError(
			"Copy a Doc link credential from the app and run setup again.",
		);
	if (!cached && !(await verifiesCredential(config.data)))
		throw new SetupError(
			"The Doc link code was refused. Make a new one in the app and run this again.",
		);
	return `${JSON.stringify(config.data)}\n`;
}

function checkLaunchDomain(domain: string) {
	if (launchctl("print", domain) !== 0)
		throw new SetupError(
			"Open Terminal under your macOS login and run setup again.",
		);
}

async function configureLink(
	args: readonly string[],
	plutil: string,
	wait: Wait,
) {
	const refresh = args.length === 1 && args[0] === "--refresh";
	const [option, path] = args;
	const settingFolder = option === "--local-folder";
	const clearingFolder = option === "--clear-local-folder";
	const setup = refresh
		? undefined
		: parseSetup(args.slice(settingFolder ? 2 : clearingFolder ? 1 : 0));
	const engine = setup && docLinkEngineSchema.safeParse(setup.origin);
	if (engine && !engine.success)
		throw new SetupError(
			"Use the HTTPS engine origin supplied with your Doc setup command.",
		);
	await using _lock = await takeSetupLock();
	let snapshot: Awaited<ReturnType<typeof readSetup>> | undefined;
	let changed = false;
	try {
		const localFolder = settingFolder
			? chooseDocLocalFolder(path ?? "")
			: clearingFolder
				? null
				: undefined;
		if (localFolder && "reason" in localFolder)
			throw new SetupError(
				"Choose an existing, writable folder by its absolute path.",
			);
		snapshot = await readSetup(plutil, engine?.data);
		const {
			codexDirectory,
			domain,
			service,
			configPath,
			agentPath,
			support,
			agents,
			previousCredential,
		} = snapshot;
		if (refresh && !previousCredential?.accepted)
			throw new SetupError(
				"Doc link could not refresh its saved link. Run Doc link setup with a valid link code.",
			);
		if (refresh) checkLaunchDomain(domain);
		const config =
			setup &&
			engine &&
			(await setupConfig(setup, engine.data, snapshot, localFolder));

		await mkdir(support, { recursive: true, mode: 0o700 });
		const info = await lstat(support);
		if (
			!info.isDirectory() ||
			info.uid !== process.geteuid?.() ||
			(info.mode & 0o077) !== 0
		)
			throw new SetupError(
				"Check that you own the DoctorCRE Doc folder in Library/Application Support and set its permissions to 700.",
			);
		await mkdir(agents, { recursive: true });
		const plist = await renderLaunchAgent(
			configPath,
			join(support, "link.log"),
			codexDirectory,
		);
		if (snapshot.wasRunning && !(await stopLaunchAgent(service, wait)))
			throw new SetupError(
				"Could not stop the existing Doc link. Sign out of macOS and back in, then run setup again.",
			);
		changed = true;
		await replaceFile(agentPath, plist);
		if (config) await replaceFile(configPath, config);
		if (
			launchctl("enable", service) !== 0 ||
			launchctl("bootstrap", domain, agentPath) !== 0
		)
			throw new SetupError(
				"Could not start Doc link. Check that your macOS login allows background items and run setup again.",
			);
	} catch (error) {
		if (snapshot && (!refresh || changed))
			await restoreSetup(snapshot, changed, wait);
		throw error;
	}
}

export async function installDocLink(
	args: readonly string[],
	{
		plutil = "/usr/bin/plutil",
		wait = delay,
	}: { plutil?: string; wait?: Wait } = {},
) {
	try {
		await configureLink(args, plutil, wait);
		process.stdout.write("Doc link is ready.\n");
	} catch (error) {
		const message =
			error instanceof SetupError
				? error.message
				: "Could not finish Doc link setup. Check that you can write to your Library folder and run setup again.";
		process.stderr.write(`${message}\n`);
		process.exitCode = 1;
	}
}

if (import.meta.main) await installDocLink(process.argv.slice(2));
