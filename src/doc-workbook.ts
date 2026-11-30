import { crc32 } from "node:zlib";
import { XMLValidator } from "fast-xml-parser";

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
	start: number;
	end: number;
	payload: Buffer;
	stored: boolean;
	expanded: number;
	crc: number;
	xml: boolean;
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

function isWorkbookXml(bytes: Buffer) {
	const xml = new TextDecoder("utf-8", {
		fatal: true,
		ignoreBOM: false,
	}).decode(bytes);
	return (
		// biome-ignore lint/suspicious/noControlCharactersInRegex: XMLValidator accepts XML 1.0 forbidden characters.
		!/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/u.test(xml) &&
		XMLValidator.validate(xml, { allowBooleanAttributes: false }) === true
	);
}

async function validPayload(entry: WorkbookEntry) {
	try {
		const { payload, expanded, crc, xml } = entry;
		if (entry.stored)
			return crc32(payload) === crc && (!xml || isWorkbookXml(payload));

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

		const xmlBytes = xml ? Buffer.alloc(expanded) : undefined;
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
		return (
			length === expanded &&
			checksum === crc &&
			(!xmlBytes || isWorkbookXml(xmlBytes))
		);
	} catch {
		return false;
	}
}

export async function isCompleteWorkbook(bytes: Buffer) {
	const end = directoryEnd(bytes);
	if (end < 0 || bytes.readUInt32LE(end + 4) !== 0) return false;

	const count = bytes.readUInt16LE(end + 10);
	const directory = bytes.readUInt32LE(end + 16);
	if (
		count !== bytes.readUInt16LE(end + 8) ||
		directory + bytes.readUInt32LE(end + 12) !== end ||
		count * centralSize > end - directory
	)
		return false;

	const names = new Set<string>();
	const required = new Set([
		"[Content_Types].xml",
		"_rels/.rels",
		"xl/workbook.xml",
	]);
	const ranges: WorkbookEntry[] = [];
	let totalExpanded = 0;
	let entry = directory;
	for (let index = 0; index < count; index++) {
		if (
			entry + centralSize > end ||
			bytes.readUInt32LE(entry) !== centralSignature
		)
			return false;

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
			return false;

		const localName = local + localSize;
		const data = localName + nameLength + bytes.readUInt16LE(local + 28);
		let dataEnd = data + compressed;
		if (
			dataEnd > directory ||
			!bytes
				.subarray(localName, localName + nameLength)
				.equals(bytes.subarray(nameStart, nameEnd))
		)
			return false;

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
			if (dataEnd > directory) return false;
		}
		if (
			bytes.readUInt32LE(metadata) !== crc ||
			bytes.readUInt32LE(metadata + 4) !== compressed ||
			bytes.readUInt32LE(metadata + 8) !== expanded
		)
			return false;

		const name = bytes.toString("latin1", nameStart, nameEnd);
		if (names.has(name)) return false;
		names.add(name);
		const xml = required.delete(name);
		if (xml && (expanded === 0 || expanded > maxWorkbookXmlSize)) return false;
		ranges.push({
			start: local,
			end: dataEnd,
			payload: bytes.subarray(data, data + compressed),
			stored: method === 0,
			expanded,
			crc,
			xml,
		});
		entry = next;
	}

	let cursor = 0;
	for (const range of ranges.sort((a, b) => a.start - b.start)) {
		if (range.start !== cursor) return false;
		cursor = range.end;
	}
	if (entry !== end || cursor !== directory || required.size !== 0)
		return false;
	for (const range of ranges) {
		if (!(await validPayload(range))) return false;
	}
	return true;
}
