import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { checkFile } from "../../../client-portal/file-check.ts";
import {
	type FrozenTourPacketProjection,
	PACKET_MAX_PDF_BYTES,
	packetObjectKey,
} from "./model.ts";
import { renderTourPacketHtml } from "./template.ts";

export class PacketRenderError extends Error {
	readonly reason:
		| "unsafe_html"
		| "packet_font_unavailable"
		| "renderer_unavailable"
		| "renderer_failed"
		| "invalid_pdf"
		| "page_count_mismatch";

	constructor(reason: PacketRenderError["reason"], message: string) {
		super(message);
		this.name = "PacketRenderError";
		this.reason = reason;
	}
}

export type PdfRenderer = (input: {
	html: string;
	expectedPageCount: number;
}) => Promise<Uint8Array>;

export type BrowserRunPdfBinding = {
	quickAction(
		action: "pdf",
		options: Record<string, unknown>,
	): Promise<Response>;
};

export function isBrowserRunPdfBinding(
	value: unknown,
): value is BrowserRunPdfBinding {
	return (
		typeof value === "object" &&
		value !== null &&
		"quickAction" in value &&
		typeof value.quickAction === "function"
	);
}

const FORBIDDEN_HTML_PATTERNS: readonly [RegExp, string][] = [
	[/<script\b/i, "script tag"],
	[/<iframe\b/i, "iframe tag"],
	[/<object\b/i, "object tag"],
	[/<embed\b/i, "embed tag"],
	[/javascript:/i, "javascript URI"],
	[/\bsrc\s*=\s*["']\s*(?:https?:|\/\/)/i, "external src URL"],
	[/\burl\(\s*["']?\s*(?:https?:|\/\/)/i, "external CSS url()"],
	[/<link\b[^>]*\bhref\s*=\s*["']\s*(?:https?:|\/\/)/i, "external link href"],
	[/<meta\b[^>]*http-equiv\s*=\s*["']?refresh/i, "meta refresh"],
];

export function assertSelfContainedPacketHtml(html: string): void {
	for (const [pattern, label] of FORBIDDEN_HTML_PATTERNS) {
		if (pattern.test(html)) {
			throw new PacketRenderError(
				"unsafe_html",
				`Tour packet HTML contains forbidden ${label}`,
			);
		}
	}
}

function inspectPdfPageCount(bytes: Uint8Array): number | null {
	const latin1 = Buffer.from(bytes).toString("latin1");
	const counts: number[] = [];
	for (const match of latin1.matchAll(
		/\/Type\s*\/Pages\b[\s\S]{0,400}?\/Count\s+(\d+)\b/g,
	)) {
		const count = Number(match[1]);
		if (Number.isSafeInteger(count) && count > 0) counts.push(count);
	}
	for (const match of latin1.matchAll(
		/\/Count\s+(\d+)\b[\s\S]{0,400}?\/Type\s*\/Pages\b/g,
	)) {
		const count = Number(match[1]);
		if (Number.isSafeInteger(count) && count > 0) counts.push(count);
	}
	if (counts.length > 0) return Math.max(...counts);
	const pageLeaves = latin1.match(/\/Type\s*\/Page\b(?!s)/g);
	return pageLeaves && pageLeaves.length > 0 ? pageLeaves.length : null;
}

export function validateRenderedPdf(
	bytes: Uint8Array,
	expectedPageCount?: number,
): { sha256: string; byteLength: number; observedPageCount: number | null } {
	if (bytes.byteLength < 64 || bytes.byteLength > PACKET_MAX_PDF_BYTES) {
		throw new PacketRenderError(
			"invalid_pdf",
			`Rendered PDF size ${bytes.byteLength} is out of bounds`,
		);
	}
	const buffer = Buffer.from(bytes);
	if (!checkFile(buffer, "application/pdf")) {
		throw new PacketRenderError(
			"invalid_pdf",
			"Rendered bytes failed PDF structure validation",
		);
	}
	const observedPageCount = inspectPdfPageCount(bytes);
	if (
		expectedPageCount !== undefined &&
		observedPageCount !== null &&
		observedPageCount !== expectedPageCount
	) {
		throw new PacketRenderError(
			"page_count_mismatch",
			`Rendered PDF has ${observedPageCount} pages, expected ${expectedPageCount}`,
		);
	}
	const sha256 = createHash("sha256").update(buffer).digest("hex");
	return { sha256, byteLength: buffer.byteLength, observedPageCount };
}

export function createBrowserRunPdfRenderer(
	browser: BrowserRunPdfBinding,
): PdfRenderer {
	return async ({ html }) => {
		assertSelfContainedPacketHtml(html);
		const response = await browser.quickAction("pdf", {
			html,
			setJavaScriptEnabled: false,
			emulateMediaType: "print",
			cacheTTL: 0,
			rejectRequestPattern: ["^https?://", "^wss?://", "^ftp://"],
			pdfOptions: {
				format: "letter",
				preferCSSPageSize: true,
				printBackground: true,
				displayHeaderFooter: false,
				margin: { top: "0", right: "0", bottom: "0", left: "0" },
			},
		});
		if (!response.ok) {
			throw new PacketRenderError(
				"renderer_failed",
				`Browser Run PDF action returned HTTP ${response.status}`,
			);
		}
		const contentType = response.headers.get("content-type") ?? "";
		if (!contentType.toLowerCase().includes("application/pdf")) {
			throw new PacketRenderError(
				"invalid_pdf",
				`Browser Run returned unexpected content type ${contentType}`,
			);
		}
		return new Uint8Array(await response.arrayBuffer());
	};
}

export type RenderedTourPacket = {
	pdfBytes: Uint8Array;
	pdfSha256: string;
	byteLength: number;
	contentDigest: string;
	pageCount: number;
	templateVersion: FrozenTourPacketProjection["templateVersion"];
	projection: FrozenTourPacketProjection;
};

export async function renderTourPacket(
	projection: FrozenTourPacketProjection,
	renderPdf: PdfRenderer,
): Promise<RenderedTourPacket> {
	if (projection.fonts.length === 0) {
		throw new PacketRenderError(
			"packet_font_unavailable",
			"Pinned tour packet font is required before rendering",
		);
	}
	const { html, pageCount } = renderTourPacketHtml(projection);
	assertSelfContainedPacketHtml(html);
	let pdfBytes: Uint8Array;
	try {
		pdfBytes = await renderPdf({ html, expectedPageCount: pageCount });
	} catch (error) {
		if (error instanceof PacketRenderError) throw error;
		throw new PacketRenderError(
			"renderer_failed",
			error instanceof Error ? error.message : "PDF renderer threw an error",
		);
	}
	const validated = validateRenderedPdf(pdfBytes, pageCount);
	return {
		pdfBytes,
		pdfSha256: validated.sha256,
		byteLength: validated.byteLength,
		contentDigest: projection.contentDigest,
		pageCount,
		templateVersion: projection.templateVersion,
		projection,
	};
}

export type PacketBucket = {
	get(key: string): Promise<{ body: ReadableStream<Uint8Array> } | null>;
	put(
		key: string,
		value: Uint8Array,
		options?: {
			httpMetadata?: { contentType?: string };
			onlyIf?: { etagDoesNotMatch: string };
			sha256?: string;
		},
	): Promise<unknown>;
};

export async function storeTourPacketPdf(
	bucket: PacketBucket,
	deal: string,
	rendered: RenderedTourPacket,
): Promise<string> {
	const key = packetObjectKey(deal, rendered.pdfSha256);
	await bucket.put(key, rendered.pdfBytes, {
		httpMetadata: { contentType: "application/pdf" },
		onlyIf: { etagDoesNotMatch: "*" },
		sha256: rendered.pdfSha256,
	});
	return key;
}
