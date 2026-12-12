// The engine seeds these document_kind slugs in schema/copy-deal-files.sql.
export const documentKinds = [
	["loi", "LOI"],
	["counter", "Counter"],
	["lease", "Lease"],
	["amendment", "Amendment"],
	["invoice", "Invoice"],
	["other", "Other"],
] as const;
export type DocumentKind = (typeof documentKinds)[number][0];

// Checked in order: a lease amendment is an amendment and a counter to an LOI is a counter.
const kindWords: [DocumentKind, RegExp][] = [
	["amendment", /\b(amendment|amended|addendum)\b/],
	["counter", /\b(counter|counteroffer|counter offer)\b/],
	["invoice", /\b(invoice|bill)\b/],
	["loi", /\b(loi|letter of intent)\b/],
	["lease", /\b(lease|sublease)\b/],
];

const words = (name: string) =>
	name
		.toLowerCase()
		.replace(/\.[a-z0-9]{1,5}$/, "")
		.replace(/[^a-z0-9]+/g, " ")
		.trim();

export function documentKindFromName(name: string): DocumentKind {
	const text = words(name);
	return kindWords.find(([, pattern]) => pattern.test(text))?.[0] ?? "other";
}

const revisionMarks =
	/\b(v|ver|version|rev|revision|draft|final|redline|redlined|clean|executed|signed|copy|updated)\s?\d*\b/g;

/** Names that differ only by version marks, copy numbers or status words belong to one document. */
export function documentLineage(name: string) {
	return words(name.replace(/\(\d+\)/g, " "))
		.replace(revisionMarks, " ")
		.replace(/\s+/g, " ")
		.trim();
}

type FiledVersion = {
	id: string;
	name: string;
	kind: string | null;
	version: number;
	supersedes_id?: string | null;
};

/** The versions no later version replaces. */
export function currentVersions<
	T extends Pick<FiledVersion, "id" | "supersedes_id">,
>(filed: T[]) {
	const replaced = new Set(filed.map(({ supersedes_id }) => supersedes_id));
	return filed.filter(({ id }) => !replaced.has(id));
}

/** The one current filing a changed file of this kind and lineage would replace. */
export function revisionCandidate(
	file: { name: string; kind: string },
	filed: FiledVersion[],
) {
	const lineage = documentLineage(file.name);
	// "Other" is the catch-all, so a shared name there (image001.png) says nothing about lineage.
	if (!lineage || file.kind === "other") return;
	const matches = currentVersions(filed).filter(
		(document) =>
			document.kind === file.kind && documentLineage(document.name) === lineage,
	);
	const newest = Math.max(...matches.map(({ version }) => version));
	const [head, tie] = matches.filter(({ version }) => version === newest);
	return tie ? undefined : head;
}

/** The bytes of a chosen file, or nothing when only a cloud placeholder (OneDrive, iCloud) is on this computer. */
export async function localFileBytes(file: Pick<Blob, "size" | "arrayBuffer">) {
	try {
		const bytes = await file.arrayBuffer();
		if (bytes.byteLength > 0 && bytes.byteLength === file.size) return bytes;
	} catch (error) {
		if (!(error instanceof DOMException && error.name === "NotReadableError"))
			throw error;
	}
}
