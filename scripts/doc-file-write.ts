import { randomUUID } from "node:crypto";
import {
	accessSync,
	constants,
	lstatSync,
	realpathSync,
	statSync,
} from "node:fs";
import {
	basename,
	dirname,
	isAbsolute,
	join,
	relative,
	resolve,
} from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
	type DocFileAction,
	type DocLocalFolder,
	type DocLocalTarget,
	docFileBytes,
	docPreviewMaxBytes,
} from "../engine/doc-file-binding.ts";

type FolderFailure = { reason: "folder_not_writable" | "root_changed" };
type TargetFailure =
	| FolderFailure
	| {
			reason:
				| "root_unconfigured"
				| "path_rejected"
				| "target_conflict"
				| "replace_unavailable";
	  };

function directoryIdentity(path: string) {
	const info = statSync(path, { bigint: true });
	if (!info.isDirectory()) throw new Error("Doc needs an existing directory.");
	accessSync(path, constants.W_OK | constants.X_OK);
	return { device: String(info.dev), inode: String(info.ino) };
}

export function chooseDocLocalFolder(
	path: string,
): DocLocalFolder | FolderFailure {
	try {
		if (!isAbsolute(path)) return { reason: "folder_not_writable" };
		const canonical_root = realpathSync(path);
		return {
			canonical_root,
			root_identity: directoryIdentity(canonical_root),
			root_revision: randomUUID(),
		};
	} catch {
		return { reason: "folder_not_writable" };
	}
}

export function docLocalFolderStatus(folder: DocLocalFolder) {
	try {
		return realpathSync(folder.canonical_root) === folder.canonical_root &&
			isDeepStrictEqual(
				directoryIdentity(folder.canonical_root),
				folder.root_identity,
			)
			? "ready"
			: "root_changed";
	} catch {
		return "folder_not_writable";
	}
}

function relativeChild(root: string, path: string) {
	const child = relative(root, path);
	return child && !isAbsolute(child) && child.split("/")[0] !== ".."
		? child
		: undefined;
}

export function resolveDocLocalTarget(
	link_id: string,
	folder: DocLocalFolder | undefined,
	path: string,
	replace = false,
): DocLocalTarget | TargetFailure {
	if (!folder) return { reason: "root_unconfigured" };
	const status = docLocalFolderStatus(folder);
	if (status !== "ready") return { reason: status };
	const parts = (isAbsolute(path) ? path.slice(1) : path).split("/");
	const name = parts.at(-1);
	if (
		!name?.trim() ||
		name === "." ||
		name.includes(":") ||
		Buffer.byteLength(name) > 255 ||
		path.includes("\0") ||
		parts.some((part) => part === "" || part === "..")
	)
		return { reason: "path_rejected" };
	const { canonical_root, root_revision, root_identity } = folder;
	const requested = resolve(canonical_root, path);
	if (!relativeChild(canonical_root, requested))
		return { reason: "path_rejected" };
	try {
		const parent = realpathSync(dirname(requested));
		const canonical_target = join(parent, name);
		const relative_path = relativeChild(canonical_root, canonical_target);
		if (!relative_path) return { reason: "path_rejected" };
		const existing = lstatSync(canonical_target, { throwIfNoEntry: false });
		if (existing) {
			if (existing.isSymbolicLink()) {
				try {
					if (!relativeChild(canonical_root, realpathSync(canonical_target)))
						return { reason: "path_rejected" };
				} catch {
					return { reason: "path_rejected" };
				}
			}
			if (!existing.isFile()) return { reason: "path_rejected" };
			return { reason: replace ? "replace_unavailable" : "target_conflict" };
		}
		return {
			link_id,
			root_revision,
			relative_path,
			canonical_target,
			root_identity,
			parent_identity: directoryIdentity(parent),
			intent: { kind: "create", expected: "absent" },
		};
	} catch {
		return { reason: "folder_not_writable" };
	}
}

function resolveTarget(path: string) {
	const requested = resolve(path);
	const parent = realpathSync(dirname(requested));
	const named = join(parent, basename(requested));
	if (!lstatSync(named, { throwIfNoEntry: false })) {
		const { dev, ino } = statSync(parent, { bigint: true });
		return {
			target: named,
			file: {
				kind: "missing" as const,
				device: String(dev),
				inode: String(ino),
			},
		};
	}
	const target = realpathSync(named);
	const file = statSync(target, { bigint: true });
	if (!file.isFile()) throw new Error("Doc file write needs a regular file.");
	return {
		target,
		file: {
			kind: "file" as const,
			device: String(file.dev),
			inode: String(file.ino),
		},
	};
}

function bindFileWrite(path: string, bytes: Uint8Array): DocFileAction {
	const { target, file } = resolveTarget(path);
	return { target, binding: { ...docFileBytes(bytes), file } };
}

function exactText(bytes: Uint8Array) {
	try {
		const text = new TextDecoder("utf-8", {
			fatal: true,
			ignoreBOM: true,
		}).decode(bytes);
		if (!text.includes("\0")) return text;
	} catch {
		return;
	}
}

export function prepareDocFileWrite(path: string, contents: Uint8Array) {
	if (contents.byteLength > docPreviewMaxBytes)
		throw new Error("This file is too large to preview for Doc approval.");
	const bytes = Uint8Array.from(contents);
	const bound = bindFileWrite(path, bytes);
	const text = exactText(bytes);
	const approval = {
		target: bound.target,
		binding: {
			...bound.binding,
			...(text === undefined
				? { base64: Buffer.from(bytes).toString("base64") }
				: { text }),
		},
	};
	let dispatched = false;
	return {
		action: structuredClone(approval),
		async dispatch(
			authorize: (action: DocFileAction) => Promise<boolean>,
			write: (target: string, contents: Uint8Array) => void,
		) {
			if (dispatched || !(await authorize(structuredClone(approval))))
				return false;
			let current: DocFileAction;
			try {
				current = bindFileWrite(path, bytes);
			} catch {
				return false;
			}
			if (dispatched || !isDeepStrictEqual(current, bound)) return false;
			dispatched = true;
			write(current.target, bytes);
			return true;
		},
	};
}
