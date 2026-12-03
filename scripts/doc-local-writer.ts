import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	closeSync,
	constants,
	fsyncSync,
	linkSync,
	lstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	realpathSync,
	renameSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import {
	type DocExactFile,
	type DocLocalFolder,
	type DocLocalOutcome,
	type DocLocalTarget,
	docFileBytes,
	docLocalFailure,
	docLocalReceipt,
} from "../engine/doc-file-binding.ts";

export type LocalPublication = {
	operation_id: string;
	target: DocLocalTarget;
	file: DocExactFile;
};

export function openDocLocalWriter(directory: string) {
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	const info = lstatSync(directory);
	if (
		!info.isDirectory() ||
		info.uid !== process.getuid?.() ||
		(info.mode & 0o077) !== 0
	)
		throw new Error("Doc Link needs a private filing journal.");
	const journal = realpathSync(directory);
	const binary = join(journal, "doc-local-publish");
	let compiled = false;

	function run(
		{ operation_id, target, file }: LocalPublication,
		folder: DocLocalFolder | undefined,
		bytes?: Uint8Array,
		beforeReceipt?: () => void,
	): DocLocalOutcome {
		const receiptPath = join(journal, `${operation_id}.receipt`);
		const readReceipt = () =>
			docLocalReceipt.parse(JSON.parse(readFileSync(receiptPath, "utf8")));
		if (lstatSync(receiptPath, { throwIfNoEntry: false }))
			return { receipt: readReceipt() };
		const hasIntent = Boolean(
			lstatSync(join(journal, operation_id), { throwIfNoEntry: false }),
		);
		if (bytes) {
			const verified = docFileBytes(bytes);
			if (
				verified.sha256 !== file.sha256 ||
				verified.byte_count !== file.byte_count
			)
				return { reason: "artifact_unavailable" };
		}
		if (
			!folder ||
			folder.root_revision !== target.root_revision ||
			!isDeepStrictEqual(folder.root_identity, target.root_identity)
		)
			return {
				reason: !bytes || hasIntent ? "receipt_pending" : "root_changed",
			};
		if (
			join(folder.canonical_root, target.relative_path) !==
			target.canonical_target
		)
			return {
				reason: !bytes || hasIntent ? "receipt_pending" : "path_rejected",
			};
		if (!compiled) {
			if (process.platform !== "darwin") return { reason: "write_failed" };
			const pending = `${binary}.${randomUUID()}`;
			const result = spawnSync(
				"/usr/bin/clang",
				[
					"-O2",
					"-Wno-deprecated-declarations",
					"-o",
					pending,
					fileURLToPath(new URL("./doc-local-publish.c", import.meta.url)),
				],
				{ timeout: 20_000 },
			);
			if (result.status !== 0)
				return {
					reason: !bytes || hasIntent ? "receipt_pending" : "write_failed",
				};
			renameSync(pending, binary);
			compiled = true;
		}
		// The helper locks this descriptor. Holding it through receipt persistence also orders recovery.
		const lock = openSync(
			join(journal, ".writer-lock"),
			constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW,
			0o600,
		);
		try {
			const result = spawnSync(
				binary,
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
					operation_id,
					bytes ? target.intent.kind : "recover",
					dirname(target.canonical_target),
				],
				{
					input: bytes,
					encoding: "utf8",
					timeout: 30_000,
					stdio: ["pipe", "pipe", "pipe", lock],
				},
			);
			if (result.status !== 0) return { reason: "receipt_pending" };
			const [status, device, inode] = result.stdout.trim().split(" ");
			if (status === "receipt") return { receipt: readReceipt() };
			if (status !== "saved")
				return {
					reason: docLocalFailure.safeParse(status).data ?? "receipt_pending",
				};
			beforeReceipt?.();
			const receipt = docLocalReceipt.parse({
				operation_id,
				link_id: target.link_id,
				relative_path: target.relative_path,
				sha256: file.sha256,
				byte_count: file.byte_count,
				saved_at: new Date().toISOString(),
				identity: { device, inode },
			});
			const staged = `${receiptPath}.${randomUUID()}`;
			const fd = openSync(staged, "wx", 0o600);
			try {
				writeFileSync(fd, JSON.stringify(receipt));
				fsyncSync(fd);
			} finally {
				closeSync(fd);
			}
			try {
				linkSync(staged, receiptPath);
			} catch (error) {
				if (!lstatSync(receiptPath, { throwIfNoEntry: false })) throw error;
			} finally {
				unlinkSync(staged);
			}
			const dir = openSync(journal, constants.O_RDONLY | constants.O_DIRECTORY);
			try {
				fsyncSync(dir);
			} finally {
				closeSync(dir);
			}
			return { receipt: readReceipt() };
		} finally {
			closeSync(lock);
		}
	}
	return run;
}
