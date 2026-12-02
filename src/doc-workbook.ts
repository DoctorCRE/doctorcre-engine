import { posix } from "node:path";
import { crc32 } from "node:zlib";
import { SaxesParser, type SaxesTagNS } from "saxes";

const endSignature = 0x06054b50;
const centralSignature = 0x02014b50;
const localSignature = 0x04034b50;
const descriptorSignature = 0x08074b50;
const endSize = 22;
const centralSize = 46;
const localSize = 30;
const maxExpandedSize = 16 * 1024 * 1024;
const maxWorkbookXmlSize = 1024 * 1024;
const inflateChunkSize = 4 * 1024;

type WorkbookEntry = {
	utf8: number;
	start: number;
	end: number;
	payload: Buffer;
	stored: boolean;
	expanded: number;
	crc: number;
};

function directoryEnd(bytes: Buffer) {
	const earliest = Math.max(0, bytes.length - endSize - 0xffff);
	for (let offset = bytes.length - endSize; offset >= earliest; offset--) {
		if (
			bytes.readUInt32LE(offset) === endSignature &&
			offset + endSize + bytes.readUInt16LE(offset + 20) === bytes.length
		)
			return offset;
	}
	return -1;
}

const packageTypes =
	"http://schemas.openxmlformats.org/package/2006/content-types";
const packageRelationships =
	"http://schemas.openxmlformats.org/package/2006/relationships";
const spreadsheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const strictSpreadsheet = "http://purl.oclc.org/ooxml/spreadsheetml/main";
const officeRelationships =
	"http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const strictOfficeRelationships =
	"http://purl.oclc.org/ooxml/officeDocument/relationships";
const workbookPart = "xl/workbook.xml";

const malformed = (): never => {
	throw new Error("Invalid workbook XML");
};

function parseXml(
	bytes: Buffer,
	root: string,
	namespaces: string[],
	visit: (tag: SaxesTagNS, parents: readonly SaxesTagNS[]) => void,
	events?: {
		text: (text: string) => void;
		close: (tag: SaxesTagNS, parents: readonly SaxesTagNS[]) => void;
	},
) {
	const xml = new TextDecoder("utf-8", {
		fatal: true,
		ignoreBOM: false,
	}).decode(bytes);
	const parents: SaxesTagNS[] = [];
	const parser = new SaxesParser({
		xmlns: true,
		defaultXMLVersion: "1.0",
		forceXMLVersion: true,
	});
	parser.on("xmldecl", ({ version }) => {
		if (version !== "1.0") malformed();
	});
	parser.on("doctype", malformed);
	parser.on("opentag", (tag) => {
		if (
			!parents.length &&
			(tag.local !== root || !namespaces.includes(tag.uri))
		)
			malformed();
		visit(tag, parents);
		parents.push(tag);
	});
	if (events) {
		parser.on("text", events.text);
		parser.on("cdata", events.text);
	}
	parser.on("closetag", (tag) => {
		parents.pop();
		events?.close(tag, parents);
	});
	parser.write(xml).close();
}

type Relationship = { type: string; target: string; external: boolean };

const attribute = (tag: SaxesTagNS, name: string) =>
	tag.attributes[name]?.value ?? malformed();

function readRelationship(
	tag: SaxesTagNS,
	relationships: Map<string, Relationship>,
) {
	if (tag.local !== "Relationship" || tag.uri !== packageRelationships)
		malformed();
	const id = attribute(tag, "Id");
	if (relationships.has(id)) malformed();
	relationships.set(id, {
		type: attribute(tag, "Type"),
		target: attribute(tag, "Target"),
		external: tag.attributes.TargetMode?.value === "External",
	});
}

export function partName(base: string, target: string) {
	const path = decodeURIComponent(target);
	if (!path || /[\\:?#\0]/.test(path) || path.startsWith("//")) malformed();
	const name = posix.normalize(
		path.startsWith("/") ? path.slice(1) : base + path,
	);
	if (name === "." || name === ".." || name.startsWith("../")) malformed();
	return name;
}

async function validateWorkbookParts(entries: Map<string, WorkbookEntry>) {
	const readXml = async (
		name: string,
		root: string,
		namespaces: string[],
		visit: Parameters<typeof parseXml>[3],
		events?: Parameters<typeof parseXml>[4],
	) => {
		const entry = entries.get(name);
		const limit =
			root === "worksheet" || root === "sst"
				? maxExpandedSize
				: maxWorkbookXmlSize;
		if (!entry?.expanded || entry.expanded > limit) return false;
		entries.delete(name);
		return validPayload(entry, (bytes) =>
			parseXml(bytes, root, namespaces, visit, events),
		);
	};
	const contentTypes = new Map<string, string>();
	const defaults = new Map<string, string>();
	if (
		!(await readXml(
			"[Content_Types].xml",
			"Types",
			[packageTypes],
			(tag, parents) => {
				if (!parents.length) return;
				if (parents.length !== 1 || tag.uri !== packageTypes) malformed();
				switch (tag.local) {
					case "Override":
						contentTypes.set(
							partName("", attribute(tag, "PartName")).toLowerCase(),
							attribute(tag, "ContentType"),
						);
						break;
					case "Default":
						defaults.set(
							attribute(tag, "Extension").toLowerCase(),
							attribute(tag, "ContentType"),
						);
						break;
					default:
						malformed();
				}
			},
		))
	)
		return false;
	const contentType = (name: string) =>
		contentTypes.get(name.toLowerCase()) ??
		defaults.get(posix.extname(name).slice(1).toLowerCase());
	const hasType = (name: string, type: string) =>
		contentType(name) ===
		`application/vnd.openxmlformats-officedocument.spreadsheetml.${type}+xml`;
	if (!hasType(workbookPart, "sheet.main")) return false;

	const relationships = async (part: string) => {
		const found = new Map<string, Relationship>();
		const valid = await readXml(
			part,
			"Relationships",
			[packageRelationships],
			(tag, parents) => {
				if (parents.length > 1) malformed();
				if (parents.length) readRelationship(tag, found);
			},
		);
		return valid ? found : null;
	};
	const rootLinks = await relationships("_rels/.rels");
	const documentLinks = Array.from(rootLinks?.values() ?? []).filter(
		({ type }) =>
			[officeRelationships, strictOfficeRelationships].some(
				(ns) => type === `${ns}/officeDocument`,
			),
	);
	const [documentLink] = documentLinks;
	if (
		documentLinks.length !== 1 ||
		!documentLink ||
		documentLink.external ||
		partName("", documentLink.target) !== workbookPart
	)
		return false;

	const sheetIds = new Set<string>();
	let workbookNamespace = spreadsheet;
	if (
		!(await readXml(
			workbookPart,
			"workbook",
			[spreadsheet, strictSpreadsheet],
			(tag, parents) => {
				if (!parents.length) workbookNamespace = tag.uri;
				if (
					parents.length !== 2 ||
					parents[1]?.local !== "sheets" ||
					parents[1].uri !== workbookNamespace
				)
					return;
				if (tag.local !== "sheet" || tag.uri !== workbookNamespace) malformed();
				const id =
					Object.values(tag.attributes).find(
						(attr) =>
							attr.local === "id" &&
							(attr.uri === officeRelationships ||
								attr.uri === strictOfficeRelationships),
					)?.value ?? malformed();
				if (sheetIds.has(id)) malformed();
				sheetIds.add(id);
			},
		))
	)
		return false;
	const workbookLinks = await relationships("xl/_rels/workbook.xml.rels");
	if (!workbookLinks || !sheetIds.size) return false;
	const relationshipNamespace =
		workbookNamespace === strictSpreadsheet
			? strictOfficeRelationships
			: officeRelationships;
	let largestStringIndex = -1;
	for (const id of sheetIds) {
		const link = workbookLinks.get(id);
		if (
			!link ||
			link.external ||
			link.type !== `${relationshipNamespace}/worksheet`
		)
			return false;
		const name = partName("xl/", link.target);
		if (!hasType(name, "worksheet")) return false;
		let sheetData = false;
		let sharedCell: SaxesTagNS | undefined;
		let stringIndex: string | undefined;
		let readingIndex = false;
		if (
			!(await readXml(
				name,
				"worksheet",
				[workbookNamespace],
				(tag, parents) => {
					if (readingIndex) malformed();
					if (
						sharedCell &&
						parents.at(-1) === sharedCell &&
						tag.local === "v" &&
						tag.uri === workbookNamespace
					) {
						if (stringIndex !== undefined) malformed();
						stringIndex = "";
						readingIndex = true;
						return;
					}
					if (
						tag.local === "c" &&
						tag.uri === workbookNamespace &&
						tag.attributes.t?.value === "s" &&
						parents.length === 3 &&
						parents[1]?.local === "sheetData" &&
						parents[1].uri === workbookNamespace &&
						parents[2]?.local === "row" &&
						parents[2].uri === workbookNamespace
					) {
						sharedCell = tag;
						return;
					}
					if (
						parents.length !== 1 ||
						tag.local !== "sheetData" ||
						tag.uri !== workbookNamespace
					)
						return;
					if (sheetData) malformed();
					sheetData = true;
				},
				{
					text(text) {
						if (readingIndex) stringIndex += text;
					},
					close(tag, parents) {
						if (tag === sharedCell) {
							const value = stringIndex?.trim() ?? "";
							const index = Number(value);
							if (!/^\+?\d+$/.test(value) || !Number.isSafeInteger(index))
								malformed();
							largestStringIndex = Math.max(largestStringIndex, index);
							sharedCell = undefined;
							stringIndex = undefined;
						} else if (parents.at(-1) === sharedCell) {
							readingIndex = false;
						}
					},
				},
			)) ||
			!sheetData
		)
			return false;
	}
	if (largestStringIndex < 0) return contentType;
	const stringLinks = [...workbookLinks.values()].filter(
		({ type }) => type === `${relationshipNamespace}/sharedStrings`,
	);
	const [stringLink] = stringLinks;
	if (stringLinks.length !== 1 || !stringLink || stringLink.external)
		return false;
	const stringsPart = partName("xl/", stringLink.target);
	if (!hasType(stringsPart, "sharedStrings")) return false;
	let strings = 0;
	const valid = await readXml(
		stringsPart,
		"sst",
		[workbookNamespace],
		(tag, parents) => {
			if (parents.length !== 1) return;
			if (tag.uri !== workbookNamespace) malformed();
			if (tag.local === "si") strings++;
			else if (tag.local !== "extLst") malformed();
		},
	);
	return valid && largestStringIndex < strings && contentType;
}

async function validPayload(
	entry: WorkbookEntry,
	check?: (bytes: Buffer) => void,
) {
	try {
		const { payload, expanded, crc } = entry;
		if (entry.stored) {
			if (crc32(payload) !== crc) return false;
			check?.(payload);
			return true;
		}

		let offset = 0;
		// Bound the input to each inflate step as well as the total output.
		const reader = new ReadableStream<Uint8Array>({
			pull(controller) {
				const end = Math.min(offset + inflateChunkSize, payload.length);
				controller.enqueue(payload.subarray(offset, end));
				offset = end;
				if (offset === payload.length) controller.close();
			},
		})
			.pipeThrough(new DecompressionStream("deflate-raw"))
			.getReader();

		const xmlBytes = check ? Buffer.alloc(expanded) : undefined;
		let length = 0;
		let checksum = 0;
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (length + value.byteLength > expanded) {
				await reader.cancel();
				return false;
			}
			checksum = crc32(value, checksum);
			xmlBytes?.set(value, length);
			length += value.byteLength;
		}
		if (length !== expanded || checksum !== crc) return false;
		if (xmlBytes) check?.(xmlBytes);
		return true;
	} catch {
		return false;
	}
}

export function openXmlPackage(bytes: Buffer) {
	const end = directoryEnd(bytes);
	if (end < 0 || bytes.readUInt32LE(end + 4) !== 0) return null;

	const count = bytes.readUInt16LE(end + 10);
	const directory = bytes.readUInt32LE(end + 16);
	if (
		count !== bytes.readUInt16LE(end + 8) ||
		directory + bytes.readUInt32LE(end + 12) !== end ||
		count * centralSize > end - directory
	)
		return null;

	const entries = new Map<string, WorkbookEntry>();
	let totalExpanded = 0;
	let entry = directory;
	for (let index = 0; index < count; index++) {
		if (
			entry + centralSize > end ||
			bytes.readUInt32LE(entry) !== centralSignature
		)
			return null;

		const flags = bytes.readUInt16LE(entry + 8);
		const method = bytes.readUInt16LE(entry + 10);
		const crc = bytes.readUInt32LE(entry + 16);
		const compressed = bytes.readUInt32LE(entry + 20);
		const expanded = bytes.readUInt32LE(entry + 24);
		totalExpanded += expanded;
		const nameLength = bytes.readUInt16LE(entry + 28);
		const nameStart = entry + centralSize;
		const nameEnd = nameStart + nameLength;
		const next =
			nameEnd + bytes.readUInt16LE(entry + 30) + bytes.readUInt16LE(entry + 32);
		const local = bytes.readUInt32LE(entry + 42);
		if (
			!nameLength ||
			next > end ||
			bytes.readUInt16LE(entry + 34) !== 0 ||
			(flags & ~0x080e) !== 0 ||
			(method !== 0 && method !== 8) ||
			(method === 0 && compressed !== expanded) ||
			totalExpanded > maxExpandedSize ||
			local + localSize > directory ||
			bytes.readUInt32LE(local) !== localSignature ||
			bytes.readUInt16LE(local + 6) !== flags ||
			bytes.readUInt16LE(local + 8) !== method ||
			bytes.readUInt16LE(local + 26) !== nameLength
		)
			return null;

		const localName = local + localSize;
		const data = localName + nameLength + bytes.readUInt16LE(local + 28);
		let dataEnd = data + compressed;
		if (
			dataEnd > directory ||
			!bytes
				.subarray(localName, localName + nameLength)
				.equals(bytes.subarray(nameStart, nameEnd))
		)
			return null;

		let metadata = local + 14;
		if (flags & 8) {
			// Streamed ZIP entries write their checksum and lengths after the data.
			metadata = dataEnd;
			if (
				metadata + 16 <= directory &&
				bytes.readUInt32LE(metadata) === descriptorSignature
			)
				metadata += 4;
			dataEnd = metadata + 12;
			if (dataEnd > directory) return null;
		}
		if (
			bytes.readUInt32LE(metadata) !== crc ||
			bytes.readUInt32LE(metadata + 4) !== compressed ||
			bytes.readUInt32LE(metadata + 8) !== expanded
		)
			return null;

		const name = bytes.toString("latin1", nameStart, nameEnd);
		if (
			entries.has(name) ||
			name.startsWith("/") ||
			/^[a-z]:/i.test(name) ||
			name.includes("\\") ||
			name.includes("\0") ||
			name.split("/").includes("..")
		)
			return null;
		entries.set(name, {
			utf8: flags & 0x0800,
			start: local,
			end: dataEnd,
			payload: bytes.subarray(data, data + compressed),
			stored: method === 0,
			expanded,
			crc,
		});
		entry = next;
	}

	let cursor = 0;
	for (const range of Array.from(entries.values()).sort(
		(a, b) => a.start - b.start,
	)) {
		if (range.start !== cursor) return null;
		cursor = range.end;
	}
	if (entry !== end || cursor !== directory) return null;
	return entries;
}

const xmlMediaType =
	/^(?:[^;]*[+/]xml|application\/vnd\.openxmlformats-officedocument\.vmlDrawing)(?=\s*;|$)/i;
const xmlStart =
	/^(?:\xef\xbb\xbf|\xff\xfe|\xfe\xff)?[ \t\r\n]*<(?:!DOCTYPE\b|!--|\??[a-z_:\x80-\xff])/i;

export async function isCompleteWorkbook(bytes: Buffer) {
	const entries = openXmlPackage(bytes);
	if (!entries) return false;

	try {
		const contentType = await validateWorkbookParts(entries);
		if (!contentType) return false;
		for (const [name, entry] of entries) {
			const part = await openXmlPart(entry);
			const type = contentType(name);
			if (
				/\.(?:xml|rels|vml)$/i.test(name) ||
				xmlMediaType.test(type?.trim() ?? "") ||
				(type === undefined &&
					xmlStart.test(part.toString("latin1").replaceAll("\0", "")))
			) {
				const [first, second] = part;
				let encoding = "utf-8";
				if (first === 0xff && second === 0xfe) encoding = "utf-16le";
				if (first === 0xfe && second === 0xff) encoding = "utf-16be";
				scanOpenXml(xmlText(part, encoding), {});
			}
		}
		return true;
	} catch {
		return false;
	}
}

export async function openXmlPart(entry: WorkbookEntry | undefined) {
	let part: Buffer | undefined;
	if (
		entry &&
		(await validPayload(entry, (bytes) => {
			part = bytes;
		}))
	)
		return part ?? malformed();
	throw new Error("Invalid OpenXML part");
}

export function packOpenXml(
	parts: ReadonlyMap<string, WorkbookEntry | Buffer>,
) {
	const local: Buffer[] = [];
	const central: Buffer[] = [];
	let offset = 0;
	let directoryBytes = 0;
	for (const [name, part] of parts) {
		const entry = Buffer.isBuffer(part)
			? {
					payload: part,
					expanded: part.length,
					crc: crc32(part),
					stored: true,
					utf8: 0,
				}
			: part;
		const filename = Buffer.from(name, "latin1");
		const header = Buffer.alloc(localSize);
		header.writeUInt32LE(localSignature);
		header.writeUInt16LE(20, 4);
		header.writeUInt16LE(entry.utf8, 6);
		header.writeUInt16LE(entry.stored ? 0 : 8, 8);
		header.writeUInt16LE(33, 12);
		header.writeUInt32LE(entry.crc, 14);
		header.writeUInt32LE(entry.payload.length, 18);
		header.writeUInt32LE(entry.expanded, 22);
		header.writeUInt16LE(filename.length, 26);

		const record = Buffer.alloc(centralSize);
		record.writeUInt32LE(centralSignature);
		record.writeUInt16LE(20, 4);
		header.copy(record, 6, 4, 28);
		record.writeUInt32LE(offset, 42);
		local.push(header, filename, entry.payload);
		central.push(record, filename);
		offset += header.length + filename.length + entry.payload.length;
		directoryBytes += record.length + filename.length;
	}
	const end = Buffer.alloc(endSize);
	end.writeUInt32LE(endSignature);
	end.writeUInt16LE(parts.size, 8);
	end.writeUInt16LE(parts.size, 10);
	end.writeUInt32LE(directoryBytes, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...local, ...central, end]);
}

export type XmlSpan = { start: number; end: number };
export type XmlEdit = XmlSpan & { text: string };

export function editXml(xml: string, edits: XmlEdit[]) {
	let cursor = 0;
	const pieces: string[] = [];
	for (const { start, end, text } of edits.sort((a, b) => a.start - b.start)) {
		if (start < cursor) throw new Error("Overlapping OpenXML edits");
		pieces.push(xml.slice(cursor, start), text);
		cursor = end;
	}
	pieces.push(xml.slice(cursor));
	return pieces.join("");
}

export const xmlText = (bytes: Buffer, encoding = "utf-8") =>
	new TextDecoder(encoding, { fatal: true, ignoreBOM: false }).decode(bytes);

export function escapeXml(text: string) {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("\r", "&#13;");
}

export function scanOpenXml(
	xml: string,
	events: {
		open?: (
			tag: SaxesTagNS,
			span: XmlSpan,
			parents: readonly SaxesTagNS[],
		) => void;
		close?: (
			tag: SaxesTagNS,
			span: XmlSpan,
			parents: readonly SaxesTagNS[],
		) => void;
		text?: (text: string) => void;
	},
) {
	const parser = new SaxesParser({
		xmlns: true,
		forceXMLVersion: true,
		defaultXMLVersion: "1.0",
	});
	const parents: SaxesTagNS[] = [];
	const span = () => ({
		start: xml.lastIndexOf("<", parser.position - 1),
		end: parser.position,
	});
	parser.on("xmldecl", ({ version }) => {
		if (version !== "1.0") malformed();
	});
	parser.on("doctype", malformed);
	parser.on("opentag", (tag) => {
		events.open?.(tag, span(), parents);
		parents.push(tag);
	});
	parser.on("closetag", (tag) => {
		parents.pop();
		events.close?.(tag, span(), parents);
	});
	if (events.text) {
		parser.on("text", events.text);
		parser.on("cdata", events.text);
	}
	parser.write(xml).close();
}

export type TemplateValue = string | number | boolean | null;
const cellReference = /^([A-Z]{1,3})([1-9][0-9]{0,6})$/i;
type CellAddress = { cell: string; row: number; column: number };

function cellAddress(address: string | undefined): CellAddress | undefined {
	const match = address?.match(cellReference);
	const letters = match?.[1]?.toUpperCase();
	if (!letters) return;
	const row = Number(match?.[2]);
	let column = 0;
	for (const letter of letters)
		column = column * 26 + letter.charCodeAt(0) - 64;
	if (row <= 1048576 && column <= 16384)
		return { cell: letters + row, row, column };
}

type CellWrite = CellAddress & { value: TemplateValue };
type CellTargets = Readonly<
	Record<string, { sheet?: string | undefined; cell: string }>
>;
class ProtectedFormula extends Error {
	readonly sheet: string;
	readonly cell: string;

	constructor(sheet: string, cell: string) {
		super("A template formula is protected");
		this.sheet = sheet;
		this.cell = cell;
	}
}

function writeCell(prefix: string, write: CellWrite, original?: SaxesTagNS) {
	const attributes = original
		? Object.values(original.attributes)
				.filter(({ name }) => name !== "t" && name !== "r")
				.map(({ name, value }) => ` ${name}="${escapeXml(value)}"`)
				.join("")
		: "";
	const attrs = ` r="${write.cell}"${attributes}`;
	const value = write.value;
	if (value === null) return `<${prefix}c${attrs}/>`;
	if (typeof value === "number")
		return `<${prefix}c${attrs}><${prefix}v>${value}</${prefix}v></${prefix}c>`;
	if (typeof value === "boolean")
		return `<${prefix}c${attrs} t="b"><${prefix}v>${Number(value)}</${prefix}v></${prefix}c>`;
	return `<${prefix}c${attrs} t="inlineStr"><${prefix}is><${prefix}t xml:space="preserve">${escapeXml(value)}</${prefix}t></${prefix}is></${prefix}c>`;
}

const tagPrefix = (tag: SaxesTagNS) => (tag.prefix ? `${tag.prefix}:` : "");

function appendXmlChildren(
	open: XmlSpan,
	close: XmlSpan,
	name: string,
	text: string,
): XmlEdit {
	return open.start === close.start
		? { start: open.end - 2, end: open.end, text: `>${text}</${name}>` }
		: { start: close.start, end: close.start, text };
}

function extendDimension(range: string, writes: readonly CellWrite[]) {
	const [from, to = from] = range.split(":");
	const first = cellAddress(from);
	const last = cellAddress(to);
	if (!first || !last) return range;
	let top = first.row;
	let bottom = last.row;
	let left = first;
	let right = last;
	for (const cell of writes) {
		top = Math.min(top, cell.row);
		bottom = Math.max(bottom, cell.row);
		if (cell.column < left.column) left = cell;
		if (cell.column > right.column) right = cell;
	}
	const start = left.cell.replace(/\d+$/, String(top));
	const end = right.cell.replace(/\d+$/, String(bottom));
	return start === end ? start : `${start}:${end}`;
}

function writeWorksheet(xml: string, sheet: string, writes: CellWrite[]) {
	const edits: XmlEdit[] = [];
	const rows = new Map<number, CellWrite[]>();
	for (const write of writes.sort(
		(a, b) => a.row - b.row || a.column - b.column,
	)) {
		const row = rows.get(write.row) ?? [];
		row.push(write);
		rows.set(write.row, row);
	}
	const pending = rows.entries();
	let nextRow = pending.next().value;
	let lastRow = 0;
	let sheetData: { tag: SaxesTagNS; open: XmlSpan } | undefined;
	let row:
		| { tag: SaxesTagNS; open: XmlSpan; cells: CellWrite[]; column: number }
		| undefined;
	let cell: { tag: SaxesTagNS; open: XmlSpan; write: CellWrite } | undefined;
	const newRowsBefore = (limit: number, prefix: string) => {
		const newRows: string[] = [];
		while (nextRow && nextRow[0] < limit) {
			const [number, cells] = nextRow;
			newRows.push(
				`<${prefix}row r="${number}">${cells.map((write) => writeCell(prefix, write)).join("")}</${prefix}row>`,
			);
			nextRow = pending.next().value;
		}
		return newRows.join("");
	};
	const insert = (at: number, text: string) => {
		if (text) edits.push({ start: at, end: at, text });
	};

	scanOpenXml(xml, {
		open(tag, span, parents) {
			if (tag.uri !== parents[0]?.uri) return;
			if (tag.local === "dimension" && parents.length === 1) {
				const ref = tag.attributes.ref?.value;
				if (!ref) return;
				const extended = extendDimension(ref, writes);
				if (extended === ref) return;
				const attributes = Object.values(tag.attributes)
					.map(
						({ name, value }) =>
							` ${name}="${escapeXml(name === "ref" ? extended : value)}"`,
					)
					.join("");
				edits.push({
					...span,
					text: `<${tag.name}${attributes}${tag.isSelfClosing ? "/" : ""}>`,
				});
			} else if (tag.local === "sheetData" && parents.length === 1) {
				sheetData = { tag, open: span };
			} else if (
				tag.local === "row" &&
				sheetData &&
				parents.at(-1) === sheetData.tag
			) {
				const number = tag.attributes.r
					? Number(tag.attributes.r.value)
					: lastRow + 1;
				if (!Number.isInteger(number) || number <= lastRow || number > 1048576)
					malformed();
				lastRow = number;
				insert(span.start, newRowsBefore(number, tagPrefix(sheetData.tag)));
				if (nextRow && nextRow[0] === number) {
					row = { tag, open: span, cells: nextRow[1], column: 0 };
					nextRow = pending.next().value;
				}
			} else if (tag.local === "c" && row && parents.at(-1) === row.tag) {
				const column =
					cellAddress(tag.attributes.r?.value)?.column ?? row.column + 1;
				if (column <= row.column) malformed();
				row.column = column;
				while (row.cells[0] && row.cells[0].column < column) {
					const write = row.cells.shift();
					if (write) insert(span.start, writeCell(tagPrefix(row.tag), write));
				}
				if (row.cells[0]?.column === column) {
					const write = row.cells.shift();
					if (write) cell = { tag, open: span, write };
				}
			} else if (tag.local === "f" && cell && parents.at(-1) === cell.tag) {
				throw new ProtectedFormula(sheet, cell.write.cell);
			} else if (tag.local === "extLst" && row && parents.at(-1) === row.tag) {
				insert(
					span.start,
					row.cells
						.splice(0)
						.map((write) => writeCell(tagPrefix(row?.tag ?? tag), write))
						.join(""),
				);
			}
		},
		close(tag, span) {
			if (cell?.tag === tag) {
				edits.push({
					start: cell.open.start,
					end: span.end,
					text: writeCell(tagPrefix(tag), cell.write, tag),
				});
				cell = undefined;
			}
			if (row?.tag === tag) {
				const prefix = tagPrefix(tag);
				const text = row.cells
					.map((write) => writeCell(prefix, write))
					.join("");
				if (text) edits.push(appendXmlChildren(row.open, span, tag.name, text));
				row = undefined;
			}
			if (sheetData?.tag === tag) {
				const text = newRowsBefore(Infinity, tagPrefix(tag));
				if (text)
					edits.push(appendXmlChildren(sheetData.open, span, tag.name, text));
			}
		},
	});
	return editXml(xml, edits);
}

function workbookSheets(xml: string) {
	const sheets = new Map<string, string>();
	const edits: XmlEdit[] = [];
	let root: { open: XmlSpan; tag: SaxesTagNS } | undefined;
	let calcAt: number | undefined;
	scanOpenXml(xml, {
		open(tag, span, parents) {
			if (!parents.length) root = { open: span, tag };
			if (tag.uri !== root?.tag.uri) return;
			if (
				parents.length === 2 &&
				parents[1]?.local === "sheets" &&
				tag.local === "sheet"
			) {
				const name = attribute(tag, "name");
				const id =
					Object.values(tag.attributes).find(
						(attr) =>
							attr.local === "id" &&
							(attr.uri === officeRelationships ||
								attr.uri === strictOfficeRelationships),
					)?.value ?? malformed();
				if (sheets.has(name)) malformed();
				sheets.set(name, id);
			}
			if (parents.length !== 1) return;
			if (tag.local === "calcPr") {
				const attributes = Object.values(tag.attributes)
					.filter(({ name }) => name !== "fullCalcOnLoad")
					.map(({ name, value }) => ` ${name}="${escapeXml(value)}"`)
					.join("");
				edits.push({
					...span,
					text: `<${tag.name}${attributes} fullCalcOnLoad="1"${tag.isSelfClosing ? "/" : ""}>`,
				});
			} else if (
				[
					"oleSize",
					"customWorkbookViews",
					"pivotCaches",
					"smartTagPr",
					"smartTagTypes",
					"webPublishing",
					"fileRecoveryPr",
					"webPublishObjects",
					"extLst",
				].includes(tag.local)
			) {
				calcAt ??= span.start;
			}
		},
		close(tag, span) {
			if (tag !== root?.tag || edits.length) return;
			const text = `<${tagPrefix(tag)}calcPr fullCalcOnLoad="1"/>`;
			edits.push(
				calcAt === undefined
					? appendXmlChildren(root.open, span, tag.name, text)
					: { start: calcAt, end: calcAt, text },
			);
		},
	});
	return { sheets, workbook: editXml(xml, edits) };
}

export async function populateWorkbook(
	bytes: Buffer,
	values: Readonly<Record<string, TemplateValue>>,
	cells: CellTargets,
) {
	if (!(await isCompleteWorkbook(bytes)))
		throw new Error("Invalid workbook template");
	const entries = openXmlPackage(bytes);
	if (!entries) throw new Error("Invalid workbook template");
	const { sheets, workbook } = workbookSheets(
		xmlText(await openXmlPart(entries.get(workbookPart))),
	);
	const writesBySheet = new Map<string, Map<string, CellWrite>>();
	const defaultSheet = sheets.keys().next().value;
	for (const [field, value] of Object.entries(values)) {
		const mapped = Object.hasOwn(cells, field) ? cells[field] : undefined;
		const bang = field.lastIndexOf("!");
		const address = cellAddress(mapped?.cell ?? field.slice(bang + 1));
		if (!address) {
			if (mapped || bang >= 0)
				throw new Error("Invalid workbook template cell");
			continue;
		}
		const sheet =
			mapped?.sheet ??
			(mapped || bang < 0 ? defaultSheet : field.slice(0, bang));
		if (!sheet || !sheets.has(sheet))
			throw new Error("Unknown workbook template sheet");
		const writes = writesBySheet.get(sheet) ?? new Map();
		writes.set(address.cell, { ...address, value });
		writesBySheet.set(sheet, writes);
	}
	const links = new Map<string, Relationship>();
	parseXml(
		await openXmlPart(entries.get("xl/_rels/workbook.xml.rels")),
		"Relationships",
		[packageRelationships],
		(tag, parents) => {
			if (parents.length) readRelationship(tag, links);
		},
	);
	const output = new Map<string, WorkbookEntry | Buffer>([
		[workbookPart, Buffer.from(workbook)],
	]);
	for (const [part, entry] of entries) {
		if (part !== workbookPart) output.set(part, entry);
	}
	try {
		for (const [sheet, writes] of writesBySheet) {
			const link = links.get(sheets.get(sheet) ?? "") ?? malformed();
			const part = partName("xl/", link.target);
			const xml = xmlText(await openXmlPart(entries.get(part)));
			output.set(
				part,
				Buffer.from(writeWorksheet(xml, sheet, [...writes.values()])),
			);
		}
	} catch (error) {
		if (!(error instanceof ProtectedFormula)) throw error;
		return {
			status: 422 as const,
			error: "formula_cell_protected" as const,
			sheet: error.sheet,
			cell: error.cell,
		};
	}
	const populated = packOpenXml(output);
	if (!(await isCompleteWorkbook(populated)))
		throw new Error("Invalid populated workbook");
	return { bytes: populated };
}
