import { lstatSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
	type DocFileAction,
	docFileBytes,
	docPreviewMaxBytes,
} from "../engine/doc-file-binding.ts";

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
