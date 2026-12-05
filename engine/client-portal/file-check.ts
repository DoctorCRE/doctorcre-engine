import { crc32, inflateSync } from "node:zlib";

export const FILE_LIMIT = 25 * 1024 * 1024;
export const FILE_TYPE_MESSAGE = "Please upload a PDF, JPEG or PNG";

const extensions = {
	"application/pdf": ["pdf"],
	"image/jpeg": ["jpg", "jpeg"],
	"image/png": ["png"],
};

export const fileTypes = Object.keys(extensions);
export type FileType = keyof typeof extensions;

export function isFileType(value: unknown): value is FileType {
	return typeof value === "string" && Object.hasOwn(extensions, value);
}

export function matchesFileName(name: string, mime: FileType) {
	const dot = name.lastIndexOf(".");
	return (
		dot > 0 && extensions[mime].includes(name.slice(dot + 1).toLowerCase())
	);
}

const validDimensions = (width: number, height: number) =>
	width > 0 &&
	height > 0 &&
	width <= 8192 &&
	height <= 8192 &&
	width * height <= 16 * 1024 * 1024;

function pdf(bytes: Buffer) {
	const source = bytes.toString("latin1");
	if (!/^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(source)) return false;
	const end = /startxref[\r\n \t]+(\d+)[\r\n \t]+%%EOF[\r\n \t\f]*$/.exec(
		source.slice(-1024),
	);
	if (!end?.[1]) return false;
	const offset = Number(end[1]);
	if (
		!Number.isSafeInteger(offset) ||
		offset < 9 ||
		offset >= bytes.length - end[0].length
	)
		return false;
	const dangerous = new Set([
		"Encrypt",
		"JavaScript",
		"Launch",
		"RichMedia",
		"EmbeddedFile",
		"XFA",
	]);
	for (const match of source.matchAll(
		/\/([^\p{Cc}\s()[\]<>/%]{1,72})(?=[\p{Cc}\s()[\]<>/%]|$)/gu,
	)) {
		const name = match[1]?.replace(/#([0-9a-f]{2})/gi, (_, hex: string) =>
			String.fromCharCode(Number.parseInt(hex, 16)),
		);
		if (name && dangerous.has(name)) return false;
	}

	const xref = source.slice(offset, -end[0].length);
	if (/^xref\s/.test(xref)) {
		const tableEnd = xref.lastIndexOf("trailer");
		if (
			tableEnd < 4 ||
			!/^trailer\s*<<[\s\S]*>>\s*$/.test(xref.slice(tableEnd)) ||
			!/\/Size\s+[1-9]\d*\b/.test(xref.slice(tableEnd))
		)
			return false;
		const space = /\s*/y;
		const sectionLine = /(\d+)[ \t]+([1-9]\d*)[ \t]*(?:\r\n|\r|\n)/y;
		const entryLine = /(\d{10})[ \t](\d{5})[ \t]([fn])[ \t]*(?:\r\n|\r|\n)/y;
		let at = 4;
		let inUse = false;
		while (at < tableEnd) {
			space.lastIndex = at;
			space.exec(xref);
			at = space.lastIndex;
			if (at === tableEnd) break;
			sectionLine.lastIndex = at;
			const section = sectionLine.exec(xref);
			if (!section) return false;
			const count = Number(section[2]);
			const first = Number(section[1]);
			at = sectionLine.lastIndex;
			if (!Number.isSafeInteger(first) || count > (tableEnd - at) / 19)
				return false;
			entryLine.lastIndex = at;
			for (let index = 0; index < count; index++) {
				const entry = entryLine.exec(xref);
				if (!entry) return false;
				if (entry[3] === "n") {
					const start = Number(entry[1]);
					const header = /^(\d+)\s+(\d+)\s+obj\b/.exec(
						source.slice(start, start + 64),
					);
					if (
						!header ||
						Number(header[1]) !== first + index ||
						Number(header[2]) !== Number(entry[2])
					)
						return false;
					inUse = true;
				}
			}
			at = entryLine.lastIndex;
		}
		return inUse;
	}

	const header = /^\d+\s+\d+\s+obj\s*<<([\s\S]*?)>>\s*stream(?:\r\n|\n)/.exec(
		xref.slice(0, 8192),
	);
	const dictionary = header?.[1];
	const length = Number(
		dictionary && /\/Length\s+(\d+)\b(?!\s+\d+\s+R)/.exec(dictionary)?.[1],
	);
	return Boolean(
		header &&
			dictionary &&
			/\/Type\s*\/XRef\b/.test(dictionary) &&
			/\/Size\s+[1-9]\d*\b/.test(dictionary) &&
			/\/W\s*\[\s*\d+\s+\d+\s+\d+\s*\]/.test(dictionary) &&
			Number.isSafeInteger(length) &&
			length > 0 &&
			/^\s*endstream\s+endobj\s*$/.test(xref.slice(header[0].length + length)),
	);
}

const frameMarkers = new Set([0xc0, 0xc1, 0xc2]);

function jpegTables(segment: Buffer, huffman: boolean, tables: Set<number>) {
	for (let at = 0; at < segment.length; ) {
		const table = segment.readUInt8(at++);
		const precision = table >> 4;
		if (precision > 1 || (table & 15) > 3) return false;
		if (huffman) {
			if (at + 16 > segment.length) return false;
			let available = 1;
			let symbols = 0;
			for (const count of segment.subarray(at, at + 16)) {
				available = 2 * available - count;
				if (available <= 0) return false;
				symbols += count;
			}
			if (symbols < 1 || symbols > 256) return false;
			at += 16 + symbols;
			tables.add(table);
		} else {
			at += 64 * (precision + 1);
			tables.add(table & 15);
		}
		if (at > segment.length) return false;
	}
	return segment.length > 0;
}

function jpeg(bytes: Buffer) {
	if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
	const quantization = new Set<number>();
	const huffman = new Set<number>();
	const components = new Map<number, number>();
	const seen = new Set<number>();
	let progressive = false;
	let offset = 2;
	let scanStart: number | null = null;
	while (offset < bytes.length) {
		const markerAt = offset;
		if (bytes[offset++] !== 0xff) {
			if (scanStart === null) return false;
			continue;
		}
		while (bytes[offset] === 0xff) offset++;
		const marker = bytes[offset++];
		if (marker === undefined) return false;
		if (
			scanStart !== null &&
			(marker === 0 || (marker >= 0xd0 && marker <= 0xd7))
		)
			continue;
		if (scanStart === markerAt) return false;
		scanStart = null;
		if (marker === 0xd9)
			return (
				seen.size > 0 &&
				seen.size === components.size &&
				offset === bytes.length
			);
		if (offset + 2 > bytes.length) return false;
		const length = bytes.readUInt16BE(offset);
		const next = offset + length;
		if (length < 2 || next > bytes.length) return false;
		if (frameMarkers.has(marker)) {
			if (
				components.size ||
				length < 8 ||
				bytes[offset + 2] !== 8 ||
				!validDimensions(
					bytes.readUInt16BE(offset + 5),
					bytes.readUInt16BE(offset + 3),
				)
			)
				return false;
			progressive = marker === 0xc2;
			const count = bytes.readUInt8(offset + 7);
			if (count < 1 || count > 4 || length !== 8 + 3 * count) return false;
			for (let index = offset + 8; index < next; index += 3) {
				const component = bytes.readUInt8(index);
				const sampling = bytes.readUInt8(index + 1);
				const table = bytes.readUInt8(index + 2);
				if (
					components.has(component) ||
					table > 3 ||
					sampling >> 4 < 1 ||
					sampling >> 4 > 4 ||
					(sampling & 15) < 1 ||
					(sampling & 15) > 4
				)
					return false;
				components.set(component, table);
			}
		} else if (marker === 0xdb || marker === 0xc4) {
			if (
				!jpegTables(
					bytes.subarray(offset + 2, next),
					marker === 0xc4,
					marker === 0xc4 ? huffman : quantization,
				)
			)
				return false;
		} else if (marker === 0xda) {
			const count = bytes[offset + 2] ?? 0;
			if (!count || count > components.size || length !== 6 + 2 * count)
				return false;
			const first = bytes.readUInt8(next - 3);
			const last = bytes.readUInt8(next - 2);
			const high = bytes.readUInt8(next - 1) >> 4;
			const low = bytes.readUInt8(next - 1) & 15;
			if (
				progressive
					? last < first ||
						last > 63 ||
						(first === 0 ? last !== 0 : count !== 1) ||
						low > 13 ||
						(high !== 0 && high !== low + 1)
					: first !== 0 || last !== 63 || high !== 0 || low !== 0
			)
				return false;
			const used = new Set<number>();
			for (let index = offset + 3; index < next - 3; index += 2) {
				const component = bytes.readUInt8(index);
				const tables = bytes.readUInt8(index + 1);
				const table = components.get(component);
				if (
					table === undefined ||
					used.has(component) ||
					!quantization.has(table) ||
					(first === 0 && high === 0 && !huffman.has(tables >> 4)) ||
					(last > 0 && !huffman.has(16 | (tables & 15)))
				)
					return false;
				used.add(component);
				seen.add(component);
			}
			scanStart = next;
		} else if (
			marker === 0xdd
				? length !== 4
				: marker !== 0xfe && (marker < 0xe0 || marker > 0xef)
		) {
			return false;
		}
		offset = next;
	}
	return false;
}

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const pngDepths = new Map([
	[0, [1, 2, 4, 8, 16]],
	[2, [8, 16]],
	[3, [1, 2, 4, 8]],
	[4, [8, 16]],
	[6, [8, 16]],
]);
const pngChannels = new Map([
	[0, 1],
	[2, 3],
	[3, 1],
	[4, 2],
	[6, 4],
]);
const adam7 = [
	[0, 0, 8, 8],
	[4, 0, 8, 8],
	[0, 4, 4, 8],
	[2, 0, 4, 4],
	[0, 2, 2, 4],
	[1, 0, 2, 2],
	[0, 1, 1, 2],
] as const;

function pngPixels(
	data: Buffer,
	width: number,
	height: number,
	bits: number,
	interlaced: boolean,
) {
	const passes = interlaced ? adam7 : [[0, 0, 1, 1] as const];
	const scanlines = passes.flatMap(([x, y, dx, dy]) =>
		width > x && height > y
			? [
					{
						rows: Math.ceil((height - y) / dy),
						stride: 1 + Math.ceil((Math.ceil((width - x) / dx) * bits) / 8),
					},
				]
			: [],
	);
	const size = scanlines.reduce(
		(sum, { rows, stride }) => sum + rows * stride,
		0,
	);
	if (size > 32 * 1024 * 1024) return false;
	let buffer: Buffer;
	try {
		buffer = inflateSync(data, { maxOutputLength: size });
	} catch (error) {
		if (
			error instanceof Error &&
			"code" in error &&
			(error.code === "Z_DATA_ERROR" ||
				error.code === "Z_BUF_ERROR" ||
				error.code === "Z_NEED_DICT" ||
				error.code === "ERR_BUFFER_TOO_LARGE")
		)
			return false;
		throw error;
	}
	if (buffer.length !== size) return false;
	let offset = 0;
	for (const { rows, stride } of scanlines) {
		for (let row = 0; row < rows; row++, offset += stride) {
			if (buffer.readUInt8(offset) > 4) return false;
		}
	}
	return true;
}

function png(bytes: Buffer) {
	if (
		!bytes.subarray(0, 8).equals(pngSignature) ||
		bytes.length < 45 ||
		bytes.readUInt32BE(8) !== 13 ||
		bytes.toString("ascii", 12, 16) !== "IHDR"
	)
		return false;
	const width = bytes.readUInt32BE(16);
	const height = bytes.readUInt32BE(20);
	const depth = bytes.readUInt8(24);
	const color = bytes.readUInt8(25);
	const channels = pngChannels.get(color);
	const interlace = bytes.readUInt8(28);
	if (
		!validDimensions(width, height) ||
		!channels ||
		!pngDepths.get(color)?.includes(depth) ||
		bytes[26] !== 0 ||
		bytes[27] !== 0 ||
		interlace > 1
	)
		return false;

	let data: Buffer | undefined;
	let dataLength = 0;
	let palette = false;
	let endOfData = false;
	for (let offset = 8; offset + 12 <= bytes.length; ) {
		const size = bytes.readUInt32BE(offset);
		const end = offset + 8 + size;
		if (
			end + 4 > bytes.length ||
			crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)
		)
			return false;
		const type = bytes.toString("latin1", offset + 4, offset + 8);
		if (!/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(type)) return false;
		switch (type) {
			case "IHDR":
				if (offset !== 8) return false;
				break;
			case "PLTE":
				if (
					palette ||
					data ||
					color === 0 ||
					color === 4 ||
					!size ||
					size % 3 !== 0 ||
					size > 768 ||
					(color === 3 && size / 3 > 2 ** depth)
				)
					return false;
				palette = true;
				break;
			case "IDAT":
				if (endOfData || (color === 3 && !palette)) return false;
				data ??= Buffer.allocUnsafe(bytes.length - offset);
				bytes.copy(data, dataLength, offset + 8, end);
				dataLength += size;
				break;
			case "IEND":
				return (
					size === 0 &&
					data !== undefined &&
					dataLength > 0 &&
					end + 4 === bytes.length &&
					pngPixels(
						data.subarray(0, dataLength),
						width,
						height,
						channels * depth,
						interlace === 1,
					)
				);
			default:
				if (type[0] === type[0]?.toUpperCase()) return false;
				if (data) endOfData = true;
		}
		offset = end + 4;
	}
	return false;
}

const parsers = {
	"application/pdf": pdf,
	"image/jpeg": jpeg,
	"image/png": png,
};

export function checkFile(bytes: Buffer, mime: FileType) {
	return bytes.length > 0 && bytes.length <= FILE_LIMIT && parsers[mime](bytes);
}
