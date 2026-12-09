import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import {
	checkModelDrift,
	discoverFormalModels,
	parseSkillSyncMetadata,
	verifyFileSha256,
} from "./formal-check.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

test("discovers every formal model and each of its configs", () => {
	const models = discoverFormalModels(repoRoot);
	assert.deepEqual(
		models.map((model) => [model.name, model.spec, model.configs]),
		[
			["formal-doc-chat-claims", "DocChatClaims.tla", ["DocChatClaims.cfg"]],
			["formal-next-step-saves", "NextStepSaves.tla", ["NextStepSaves.cfg"]],
			["formal-portal-uploads", "PortalUploads.tla", ["PortalUploads.cfg"]],
			["formal-proposal-status", "ProposalStatus.tla", ["ProposalStatus.cfg"]],
			[
				"formal-push-delivery",
				"PushDelivery.tla",
				["MorningDigest.cfg", "PushDelivery.cfg"],
			],
			[
				"formal-reply-draft-release",
				"ReplyDraftRelease.tla",
				["ReplyDraftRelease.cfg"],
			],
		],
	);
});

test("every real formal skill names its sync commit and real linked files", () => {
	for (const model of discoverFormalModels(repoRoot)) {
		const { syncedAt, linkedFiles } = parseSkillSyncMetadata(
			readFileSync(model.skill, "utf8"),
		);
		assert.match(syncedAt ?? "", /^[0-9a-f]{40}$/, model.name);
		assert.ok(linkedFiles.length > 0, model.name);
		for (const file of linkedFiles) {
			assert.ok(!file.startsWith("../") && !file.startsWith("/"), file);
			assert.ok(existsSync(join(repoRoot, file)), `${model.name}: ${file}`);
		}
	}
});

test("sync metadata merges links and quoted paths without duplicates", () => {
	const sha = "a".repeat(40);
	const markdown = [
		"See [queue](../../../engine/doc-queue.ts) and [skill](../verify-engine/SKILL.md).",
		"Use the `engine_verify` snapshot and [outbox](../../../studio/mail/outbox.py).",
		`Code synced at \`${sha}\`. Review \`engine/doc-queue.ts\`, \`schema/next.sql\` and \`shared/a/../b.ts\`.`,
	].join("\n");
	assert.deepEqual(parseSkillSyncMetadata(markdown), {
		syncedAt: sha,
		linkedFiles: [
			"engine/doc-queue.ts",
			"schema/next.sql",
			"shared/b.ts",
			"studio/mail/outbox.py",
		],
	});
	assert.equal(parseSkillSyncMetadata("No sync line.").syncedAt, null);
});

test("file hashes must match exactly", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "formal-check-sha-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const file = join(dir, "tools.jar");
	writeFileSync(file, "model checker");
	const expected = createHash("sha256").update("model checker").digest("hex");
	assert.equal(verifyFileSha256(file, expected), true);
	writeFileSync(file, "model checker!");
	assert.equal(verifyFileSha256(file, expected), false);
});

function git(cwd: string, ...args: string[]): string {
	const result = spawnSync(
		"git",
		[
			"-c",
			"user.name=Test",
			"-c",
			"user.email=test@example.com",
			"-c",
			"commit.gpgsign=false",
			...args,
		],
		{ cwd, encoding: "utf8" },
	);
	assert.equal(result.status, 0, result.stderr);
	return result.stdout.trim();
}

function commitFile(repo: string, file: string, text: string): string {
	mkdirSync(join(repo, file, ".."), { recursive: true });
	writeFileSync(join(repo, file), text);
	git(repo, "add", file);
	git(repo, "commit", "-qm", `write ${file}`);
	return git(repo, "rev-parse", "HEAD");
}

test("drift compares linked files against the sync commit", (t) => {
	const repo = mkdtempSync(join(tmpdir(), "formal-check-git-"));
	t.after(() => rmSync(repo, { recursive: true, force: true }));
	git(repo, "init", "-q");
	commitFile(repo, "engine/a.ts", "one");
	const synced = commitFile(repo, "engine/b.ts", "one");
	commitFile(repo, "engine/other.ts", "unlinked change");

	const linked = ["engine/a.ts", "engine/b.ts"];
	assert.equal(checkModelDrift(repo, synced, linked).status, "synced");

	commitFile(repo, "engine/b.ts", "two");
	assert.deepEqual(checkModelDrift(repo, synced, linked), {
		status: "drifted",
		changedFiles: ["engine/b.ts"],
	});

	const missing = checkModelDrift(repo, "f".repeat(40), linked);
	assert.equal(missing.status, "unknown");
	assert.match(missing.note ?? "", /not in this clone/);
	assert.equal(checkModelDrift(repo, null, linked).status, "unknown");
});

test("drift-only CLI lists every model and exits 0", () => {
	const result = spawnSync(
		process.execPath,
		[
			fileURLToPath(new URL("formal-check.ts", import.meta.url)),
			"--drift-only",
			"--dir",
			repoRoot,
		],
		{
			encoding: "utf8",
			env: { ...process.env, GITHUB_ACTIONS: "", GITHUB_STEP_SUMMARY: "" },
		},
	);
	assert.equal(result.status, 0, result.stderr);
	for (const model of discoverFormalModels(repoRoot)) {
		assert.match(result.stdout, new RegExp(model.name));
	}
});

test("a formal skill without one spec and a config is refused", (t) => {
	const root = mkdtempSync(join(tmpdir(), "formal-check-skills-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const dir = join(root, ".claude", "skills", "formal-example");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "SKILL.md"), "");
	writeFileSync(join(dir, "Example.tla"), "");
	assert.throws(() => discoverFormalModels(root), /needs a \.cfg file/);
	writeFileSync(join(dir, "Example.cfg"), "");
	writeFileSync(join(dir, "Other.tla"), "");
	assert.throws(() => discoverFormalModels(root), /exactly one \.tla/);
});
