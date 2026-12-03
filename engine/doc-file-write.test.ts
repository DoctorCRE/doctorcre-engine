import assert from "node:assert/strict";
import {
	mkdtempDisposable,
	rename,
	symlink,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { prepareDocFileWrite } from "../scripts/doc-file-write.ts";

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
