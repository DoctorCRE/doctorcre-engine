import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import type {
	Candidate,
	ListingFacts,
} from "../../../../shared/presentation-wire.ts";
import type {
	TourCoordinate,
	TourItineraryProjection,
} from "../../../../shared/tours.ts";
import { checkFile } from "../../../client-portal/file-check.ts";

export const PACKET_TEMPLATE_VERSION = 1 as const;
export const PACKET_MAX_PDF_BYTES = 25 * 1024 * 1024;
export const PACKET_FONT_R2_KEY = "presentations/fonts/InterVariable.woff2";

const IMAGE_DATA_URL = /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/;
const FONT_DATA_URL = /^data:font\/(?:woff2|ttf);base64,[A-Za-z0-9+/=]+$/;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const SHA256_HEX = /^[a-f0-9]{64}$/;
const UUID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PacketCitation = {
	provider: string;
	reportDate?: string | undefined;
	page?: number | undefined;
};

export type PacketFacts = ListingFacts<PacketCitation>;

export type PacketFontFace = {
	family: string;
	weight: string;
	style: "normal" | "italic";
	format: "woff2" | "truetype";
	dataUrl: string;
	sha256: string;
};

export type PacketImageAsset = {
	id: string;
	sha256: string;
	contentType: "image/png" | "image/jpeg";
	dataUrl: string;
	kind: "photo" | "floor_plan" | "logo";
};

export type PacketBrand = {
	name: string;
	disclosure?: string | undefined;
	primaryColor: string;
	accentColor: string;
	logoAssetId?: string | undefined;
	logoDataUrl?: string | undefined;
	logoSha256?: string | undefined;
};

export const DEFAULT_PRACTICE_BRAND: PacketBrand = {
	name: "DoctorCRE",
	primaryColor: "#14294A",
	accentColor: "#D96B27",
};

export type PacketStopMedia = {
	cropId: string;
	kind: "photo" | "floor_plan";
	sha256: string;
	dataUrl: string;
};

export type PacketStop = {
	position: number;
	stopId: string;
	candidateId: string;
	propertyId: string | null;
	label: string;
	address: string;
	suite: string | null;
	offering: Candidate["offering"];
	appointmentLocal: string | null;
	scheduledStartLocal: string | null;
	scheduledEndLocal: string | null;
	visitMinutes: number;
	opensAt: string | null;
	closesAt: string | null;
	accessNote: string | null;
	destinationState: "reviewed" | "pending";
	destinationPoint: TourCoordinate | null;
	directionsUrl: string | null;
	facts: PacketFacts;
	photos: readonly PacketStopMedia[];
	floorPlans: readonly PacketStopMedia[];
	hasApprovedPhoto: boolean;
};

export type PacketBasemap = {
	kind: "tigerweb_transportation";
	attribution: string;
	dataUrl?: string | undefined;
	sha256?: string | undefined;
};

export type PacketAssetEntry = {
	id: string;
	sha256: string;
	contentType: "image/png" | "image/jpeg";
	kind: "photo" | "floor_plan" | "logo";
};

export type FrozenTourPacketProjection = {
	schemaVersion: 1;
	templateVersion: typeof PACKET_TEMPLATE_VERSION;
	title: string;
	generatedDate: string;
	draftRevision: number;
	brand: PacketBrand;
	itinerary: TourItineraryProjection;
	stops: readonly PacketStop[];
	basemap: PacketBasemap;
	assets: readonly PacketAssetEntry[];
	fonts: readonly PacketFontFace[];
	sources: readonly string[];
	contentDigest: string;
};

export function validatePacketBrand(brand: PacketBrand): PacketBrand {
	const name = brand.name.trim();
	if (!name || name.length > 300) {
		throw new Error("Invalid packet brand name");
	}
	if (
		!HEX_COLOR.test(brand.primaryColor) ||
		!HEX_COLOR.test(brand.accentColor)
	) {
		throw new Error("Invalid packet brand colors");
	}
	const disclosure = brand.disclosure?.trim();
	if (disclosure !== undefined && (!disclosure || disclosure.length > 2400)) {
		throw new Error("Invalid packet brand disclosure");
	}
	if (brand.logoAssetId && !UUID_PATTERN.test(brand.logoAssetId)) {
		throw new Error("Invalid packet brand logoAssetId");
	}
	if (brand.logoDataUrl && !IMAGE_DATA_URL.test(brand.logoDataUrl)) {
		throw new Error("Invalid packet brand logoDataUrl");
	}
	if (brand.logoSha256 && !SHA256_HEX.test(brand.logoSha256)) {
		throw new Error("Invalid packet brand logoSha256");
	}
	return {
		name,
		primaryColor: brand.primaryColor,
		accentColor: brand.accentColor,
		...(disclosure ? { disclosure } : {}),
		...(brand.logoAssetId
			? { logoAssetId: brand.logoAssetId.toLowerCase() }
			: {}),
		...(brand.logoDataUrl ? { logoDataUrl: brand.logoDataUrl } : {}),
		...(brand.logoSha256 ? { logoSha256: brand.logoSha256 } : {}),
	};
}

export function validatePacketFontFace(font: PacketFontFace): PacketFontFace {
	const family = font.family.trim();
	const weight = font.weight.trim();
	if (
		!family ||
		family.length > 120 ||
		!weight ||
		weight.length > 40 ||
		(font.style !== "normal" && font.style !== "italic") ||
		(font.format !== "woff2" && font.format !== "truetype") ||
		!FONT_DATA_URL.test(font.dataUrl) ||
		!SHA256_HEX.test(font.sha256)
	) {
		throw new Error(`Invalid packet font face: ${font.family}`);
	}
	return {
		family,
		weight,
		style: font.style,
		format: font.format,
		dataUrl: font.dataUrl,
		sha256: font.sha256,
	};
}

export function packetObjectKey(deal: string, pdfSha256: string): string {
	return `presentations/${deal.toLowerCase()}/packets/${pdfSha256.toLowerCase()}.pdf`;
}

export function packetFilename(tourDate: string): string {
	const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(tourDate) ? tourDate : "staged";
	return `tour-packet-${safeDate}.pdf`;
}

export function packetImageFromBytes(input: {
	id: string;
	kind: "photo" | "floor_plan" | "logo";
	contentType: "image/png" | "image/jpeg";
	bytes: Uint8Array;
}): PacketImageAsset {
	if (!UUID_PATTERN.test(input.id)) {
		throw new Error(`Invalid packet asset ID: ${input.id}`);
	}
	const buffer = Buffer.from(input.bytes);
	if (!checkFile(buffer, input.contentType)) {
		throw new Error(
			`Invalid ${input.contentType} bytes for packet asset ${input.id}`,
		);
	}
	const sha256 = createHash("sha256").update(buffer).digest("hex");
	return {
		id: input.id.toLowerCase(),
		sha256,
		contentType: input.contentType,
		dataUrl: `data:${input.contentType};base64,${buffer.toString("base64")}`,
		kind: input.kind,
	};
}

export function packetFontFromBytes(input: {
	family: string;
	weight: string;
	style: "normal" | "italic";
	format: "woff2" | "truetype";
	bytes: Uint8Array;
}): PacketFontFace {
	const buffer = Buffer.from(input.bytes);
	if (buffer.byteLength === 0) {
		throw new Error(`Empty font bytes for ${input.family}`);
	}
	const mime = input.format === "woff2" ? "font/woff2" : "font/ttf";
	const sha256 = createHash("sha256").update(buffer).digest("hex");
	return validatePacketFontFace({
		family: input.family,
		weight: input.weight,
		style: input.style,
		format: input.format,
		dataUrl: `data:${mime};base64,${buffer.toString("base64")}`,
		sha256,
	});
}
