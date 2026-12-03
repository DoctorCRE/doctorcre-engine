import assert from "node:assert/strict";
import {
	mkdir,
	mkdtempDisposable,
	readdir,
	readFile,
	realpath,
	rename,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	chooseDocLocalFolder,
	docLocalFolderStatus,
	prepareDocFileWrite,
	resolveDocLocalTarget,
} from "../scripts/doc-file-write.ts";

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
