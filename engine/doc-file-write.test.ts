import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { watch } from "node:fs";
import {
	mkdir,
	mkdtempDisposable,
	open,
	readdir,
	readFile,
	realpath,
	rename,
	symlink,
	unlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import {
	chooseDocLocalFolder,
	docLocalFolderStatus,
	prepareDocFileWrite,
	resolveDocLocalTarget,
} from "../scripts/doc-file-write.ts";
import { openDocLocalWriter } from "../scripts/doc-local-writer.ts";
import { docFileBytes } from "./doc-file-binding.ts";

test("Doc resolves an exact local target under the configured disk identities without staging", async () => {
	await using scratch = await mkdtempDisposable(join(tmpdir(), "doc-folders-"));
	const parent = await realpath(scratch.path);
	const root = join(parent, "Allowed");
	const outside = join(parent, "Allowed outside");
	await mkdir(root);
	await mkdir(outside);
	await mkdir(join(root, "Examples"));
	const alias = join(parent, "root-alias");
	await symlink(root, alias);
	const folder = chooseDocLocalFolder(alias);
	assert.ok(!("reason" in folder));
	assert.equal(folder.canonical_root, root);
	assert.equal(docLocalFolderStatus(folder), "ready");
	const link = "00000000-0000-4000-8000-000000000001";
	const path = "Examples/Example.txt";
	const resolve = (path: string, replace = false) =>
		resolveDocLocalTarget(link, folder, path, replace);
	const target = resolve(path);
	assert.ok(!("reason" in target));
	assert.equal(target.link_id, link);
	assert.equal(target.root_revision, folder.root_revision);
	assert.deepEqual(target.root_identity, folder.root_identity);
	assert.notDeepEqual(target.parent_identity, folder.root_identity);
	assert.equal(target.relative_path, path);
	assert.equal(target.canonical_target, join(root, path));
	assert.deepEqual(target.intent, { kind: "create", expected: "absent" });
	assert.deepEqual(resolve(join(root, path)), target);
	assert.deepEqual(await readdir(join(root, "Examples")), []);

	assert.deepEqual(resolveDocLocalTarget(link, undefined, path), {
		reason: "root_unconfigured",
	});
	assert.deepEqual(resolve("Missing/Example.txt"), {
		reason: "folder_not_writable",
	});
	await symlink(outside, join(root, "escape"));
	await writeFile(join(outside, "Example.txt"), "Original bytes");
	await symlink(join(outside, "Example.txt"), join(root, "outside.txt"));
	for (const path of [
		"Examples/../Example.txt",
		"Bad\0Name.txt",
		join(outside, "Example.txt"),
		"escape/Example.txt",
		"outside.txt",
		"Examples",
	]) {
		assert.deepEqual(resolve(path), { reason: "path_rejected" });
	}

	await writeFile(target.canonical_target, "Original bytes");
	assert.deepEqual(resolve(path), { reason: "target_conflict" });
	assert.deepEqual(resolve(path, true), { reason: "replace_unavailable" });
	assert.equal(
		await readFile(target.canonical_target, "utf8"),
		"Original bytes",
	);
	assert.equal(
		await readFile(join(outside, "Example.txt"), "utf8"),
		"Original bytes",
	);
	await rename(root, join(parent, "Moved"));
	await mkdir(root);
	assert.deepEqual(resolve(path), { reason: "root_changed" });
});

test("the file gate re-resolves a substituted path after approval and refuses dispatch", async () => {
	await using scratch = await mkdtempDisposable(
		join(process.cwd(), ".scratch."),
	);
	const original = join(scratch.path, "original.txt");
	const replacement = join(scratch.path, "replacement.txt");
	const selected = join(scratch.path, "selected.txt");
	await writeFile(original, "");
	await writeFile(replacement, "");
	await symlink(original, selected);
	const gate = prepareDocFileWrite(selected, Buffer.from("Exact contents"));
	assert.equal(gate.action.target, original);

	const link = join(scratch.path, "new-link");
	assert.equal(
		await gate.dispatch(
			async () => {
				await symlink(replacement, link);
				await rename(link, selected);
				return true;
			},
			() => assert.fail("dispatched to a substituted target"),
		),
		false,
	);
});

if (process.platform === "darwin") {
	test("the Mac writer reconciles both restart boundaries and refuses substituted files", async () => {
		await using scratch = await mkdtempDisposable(
			join(tmpdir(), "doc-writer-"),
		);
		const root = await realpath(scratch.path);
		const journal = join(root, "Journal");
		const destination = join(root, "Local");
		await mkdir(destination);
		const folder = chooseDocLocalFolder(destination);
		assert.ok(!("reason" in folder));
		const link = randomUUID();
		const bytes = Buffer.from("Synthetic exact text");
		const file = {
			name: "Example.txt",
			format: "text",
			mime_type: "text/plain",
			...docFileBytes(bytes),
		};
		const task = (name: string) => {
			const target = resolveDocLocalTarget(link, folder, name);
			assert.ok(!("reason" in target));
			return { operation_id: randomUUID(), target, file };
		};
		const childWriter = `
			import { readFileSync } from 'node:fs';
			import { openDocLocalWriter } from ${JSON.stringify(new URL("../scripts/doc-local-writer.ts", import.meta.url).href)};
			const { task, folder, journal, phase, bytes } = JSON.parse(readFileSync(0, 'utf8'));
			const result = openDocLocalWriter(journal)(task, folder, bytes && Buffer.from(bytes, 'base64'),
				phase === 'published' ? () => process.exit(75) : undefined);
			process.stdout.write(JSON.stringify(result));
			if (phase === 'stored') process.exitCode = 76;
		`;
		function runProcess(
			task: Parameters<ReturnType<typeof openDocLocalWriter>>[0],
			phase: "published" | "stored" | "recover",
		) {
			return spawnSync(
				process.execPath,
				["--input-type=module", "-e", childWriter],
				{
					input: JSON.stringify({
						task,
						folder,
						journal,
						phase,
						...(phase !== "recover" && { bytes: bytes.toString("base64") }),
					}),
					encoding: "utf8",
					timeout: 20_000,
				},
			);
		}
		const unacknowledged = task("Example.txt");
		assert.equal(runProcess(unacknowledged, "published").status, 75);
		assert.deepEqual(
			await readFile(unacknowledged.target.canonical_target),
			bytes,
		);
		assert.match(
			await readFile(join(journal, unacknowledged.operation_id), "utf8"),
			/Example\.txt$/,
		);
		await assert.rejects(
			readFile(join(journal, `${unacknowledged.operation_id}.receipt`)),
			{ code: "ENOENT" },
		);
		const restarted = openDocLocalWriter(journal);
		const recovery = runProcess(unacknowledged, "recover");
		assert.equal(recovery.status, 0, recovery.stderr);
		const recovered = JSON.parse(recovery.stdout);
		assert.ok("receipt" in recovered);
		assert.deepEqual(restarted(unacknowledged, folder, bytes), recovered);

		const durable = task("Acknowledgment.txt");
		const finished = runProcess(durable, "stored");
		assert.equal(finished.status, 76);
		const original = JSON.parse(finished.stdout);
		assert.ok("receipt" in original);
		await rename(
			durable.target.canonical_target,
			join(destination, "Previous.txt"),
		);
		await writeFile(durable.target.canonical_target, "Replacement after save");
		const replay = runProcess(durable, "recover");
		assert.equal(replay.status, 0, replay.stderr);
		assert.deepEqual(JSON.parse(replay.stdout), original);

		const uncertain = task("Uncertain.txt");
		assert.throws(
			() =>
				restarted(uncertain, folder, bytes, () => {
					throw Error("before receipt");
				}),
			/before receipt/,
		);
		await rename(
			uncertain.target.canonical_target,
			join(destination, "Original inode.txt"),
		);
		await writeFile(uncertain.target.canonical_target, bytes);
		assert.deepEqual(openDocLocalWriter(journal)(uncertain, folder), {
			reason: "receipt_pending",
		});
		assert.deepEqual(restarted(uncertain, folder, bytes), {
			reason: "receipt_pending",
		});

		const lostIntent = task("Lost journal entry.txt");
		assert.equal(runProcess(lostIntent, "published").status, 75);
		await unlink(join(journal, lostIntent.operation_id));
		assert.deepEqual(restarted(lostIntent, folder), {
			reason: "receipt_pending",
		});
		assert.deepEqual(await readFile(lostIntent.target.canonical_target), bytes);
	});

	test("concurrent Mac writers replay one receipt and refuse a distinct create for the same target", async () => {
		await using scratch = await mkdtempDisposable(
			join(tmpdir(), "doc-writer-contenders-"),
		);
		const journal = join(scratch.path, "Journal");
		const folder = chooseDocLocalFolder(scratch.path);
		assert.ok(!("reason" in folder));
		const name = "Concurrent example.txt";
		const target = resolveDocLocalTarget(randomUUID(), folder, name);
		assert.ok(!("reason" in target));
		const bytes = Buffer.from("Concurrent synthetic bytes");
		const file = {
			name,
			format: "text",
			mime_type: "text/plain",
			...docFileBytes(bytes),
		};
		const operation_id = randomUUID();
		const program = `
			import { readFileSync } from 'node:fs';
			import { openDocLocalWriter } from ${JSON.stringify(new URL("../scripts/doc-local-writer.ts", import.meta.url).href)};
			const { job, folder, journal, bytes } = JSON.parse(readFileSync(0, 'utf8'));
			console.log(JSON.stringify(openDocLocalWriter(journal)(job, folder, Buffer.from(bytes, 'base64'))));
		`;
		async function write(id: string, destination = target) {
			const child = spawn(process.execPath, [
				"--input-type=module",
				"-e",
				program,
			]);
			const output = new Response(Readable.toWeb(child.stdout)).text();
			child.stdin.end(
				JSON.stringify({
					job: { operation_id: id, target: destination, file },
					folder,
					journal,
					bytes: bytes.toString("base64"),
				}),
			);
			assert.deepEqual(await once(child, "close"), [0, null]);
			return JSON.parse(await output);
		}
		const [first, duplicate] = await Promise.all([
			write(operation_id),
			write(operation_id),
		]);
		assert.ok("receipt" in first);
		assert.deepEqual(duplicate, first);
		assert.deepEqual(await readFile(target.canonical_target), bytes);
		const other = resolveDocLocalTarget(
			target.link_id,
			folder,
			"Second concurrent example.txt",
		);
		assert.ok(!("reason" in other));
		const results = await Promise.all([
			write(randomUUID(), other),
			write(randomUUID(), other),
		]);
		assert.equal(results.filter((result) => "receipt" in result).length, 1);
		assert.deepEqual(
			results.find((result) => "reason" in result),
			{ reason: "target_conflict" },
		);
		assert.deepEqual(await readFile(other.canonical_target), bytes);
	});

	test("the Mac writer refuses an escaped parent, a collision and an unsafe replacement", async () => {
		await using scratch = await mkdtempDisposable(
			join(tmpdir(), "doc-writer-path-"),
		);
		const root = await realpath(scratch.path);
		const destination = join(root, "Local");
		const example = join(destination, "Nested");
		await mkdir(example, { recursive: true });
		const folder = chooseDocLocalFolder(destination);
		assert.ok(!("reason" in folder));
		const bytes = Buffer.from("Exact file");
		const file = {
			name: "Example.txt",
			format: "text",
			mime_type: "text/plain",
			...docFileBytes(bytes),
		};
		const link = randomUUID();
		const writer = openDocLocalWriter(join(root, "Journal"));
		const escaped = resolveDocLocalTarget(link, folder, "Nested/Example.txt");
		assert.ok(!("reason" in escaped));
		const moved = join(root, "Outside");
		await rename(example, moved);
		await symlink(moved, example);
		assert.deepEqual(
			writer(
				{ operation_id: randomUUID(), target: escaped, file },
				folder,
				bytes,
			),
			{ reason: "path_rejected" },
		);
		assert.deepEqual(await readdir(moved), []);

		const target = resolveDocLocalTarget(link, folder, "Example.txt");
		assert.ok(!("reason" in target));
		await writeFile(target.canonical_target, "Competing file");
		assert.deepEqual(
			writer({ operation_id: randomUUID(), target, file }, folder, bytes),
			{ reason: "target_conflict" },
		);
		assert.deepEqual(
			writer(
				{
					operation_id: randomUUID(),
					file,
					target: {
						...target,
						intent: {
							kind: "replace",
							expected_file: target.parent_identity,
							prior_sha256: file.sha256,
						},
					},
				},
				folder,
				bytes,
			),
			{ reason: "replace_unavailable" },
		);
		assert.equal(
			await readFile(target.canonical_target, "utf8"),
			"Competing file",
		);
	});
}

if (process.platform === "darwin") {
	test("the real create refuses a parent move and target collision after staging starts", async () => {
		await using scratch = await mkdtempDisposable(
			join(tmpdir(), "doc-writer-race-"),
		);
		const root = await realpath(scratch.path);
		const original = join(root, "Local");
		const parent = join(original, "Nested");
		await mkdir(parent, { recursive: true });
		const chosen = chooseDocLocalFolder(original);
		assert.ok(!("reason" in chosen));
		const folder = chosen;
		const name = "Example.txt";
		const bytes = Buffer.from("Exact bytes for create");
		const file = {
			name,
			format: "text",
			mime_type: "text/plain",
			...docFileBytes(bytes),
		};
		const journal = join(root, "Journal");
		const link = randomUUID();
		const writer = openDocLocalWriter(journal);
		const initial = resolveDocLocalTarget(link, folder, "Helper check.txt");
		assert.ok(!("reason" in initial));
		assert.ok(
			"receipt" in
				writer(
					{ operation_id: randomUUID(), target: initial, file },
					folder,
					bytes,
				),
		);
		async function race(change: () => Promise<void>) {
			const target = resolveDocLocalTarget(link, folder, `Nested/${name}`);
			assert.ok(!("reason" in target));
			const operation = randomUUID();
			const staged = Promise.withResolvers<void>();
			const watcher = watch(parent, (_event, filename) => {
				if (filename === `.doc-${operation}.tmp`) staged.resolve();
			});
			await using lock = await open(join(journal, ".writer-lock"), "r+");
			const helper = spawn(
				join(journal, "doc-local-publish"),
				[
					folder.canonical_root,
					target.relative_path,
					target.root_identity.device,
					target.root_identity.inode,
					target.parent_identity.device,
					target.parent_identity.inode,
					file.sha256,
					String(file.byte_count),
					journal,
					operation,
					"create",
					parent,
				],
				{ stdio: ["pipe", "pipe", "pipe", lock.fd] },
			);
			const { stdin, stdout } = helper;
			assert.ok(stdin && stdout);
			const output = new Response(Readable.toWeb(stdout)).text();
			const closed = once(helper, "close");
			try {
				await Promise.race([
					staged.promise,
					closed.then(() =>
						assert.fail("writer exited before the stage barrier"),
					),
				]);
				await change();
				stdin.end(bytes);
				assert.deepEqual(await closed, [0, null]);
				return (await output).trim();
			} finally {
				watcher.close();
				if (helper.exitCode === null) helper.kill();
			}
		}
		assert.equal(
			await race(() => writeFile(join(parent, name), "Competing file")),
			"target_conflict",
		);
		assert.equal(await readFile(join(parent, name), "utf8"), "Competing file");
		await unlink(join(parent, name));
		const outside = join(root, "Moved Outside");
		assert.equal(await race(() => rename(parent, outside)), "path_rejected");
		assert.deepEqual(await readdir(outside), []);
	});
}
