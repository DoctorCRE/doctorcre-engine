import { createHash } from "node:crypto";
import type { Readable } from "node:stream";
import SftpClient, { type SftpConnectConfig } from "ssh2-sftp-client";
import { z } from "zod";
import {
	FL_PANHANDLE_ZIP3,
	type LeadRadarItem,
	type LeadVertical,
} from "../../shared/lead-management-wire.ts";

export const SUNBIZ_SOURCE_ID = "sunbiz-fl-daily";
const DAY = 86_400_000;
const FILE_LIMIT = 64 * 2 ** 20;
const FILE_COUNT = 7;
const centralDate = new Intl.DateTimeFormat("en-CA", {
	timeZone: "America/Chicago",
	dateStyle: "short",
});
const envSchema = z.object({
	SUNBIZ_SFTP_USER: z.string().min(1),
	SUNBIZ_SFTP_PASSWORD: z.string().min(1),
	SUNBIZ_SFTP_HOST_KEY: z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}=?$/),
});

// Zero-based byte ranges from the Division's Corporate File Definitions.
const layout = {
	document: [0, 12],
	name: [12, 204],
	status: [204, 205],
	filingType: [205, 220],
	address: [220, 262],
	suite: [262, 304],
	city: [304, 332],
	state: [332, 334],
	zip: [334, 344],
	filed: [472, 480],
	agent: [544, 586],
} as const;

const healthcare: readonly [RegExp, LeadVertical][] = [
	[/\b(?:DENTAL|DENTISTRY|ORTHO\w*|DDS|DMD)\b/, "dental"],
	[/\b(?:OPTOMETRY|EYE|OD)\b/, "optometry"],
	[/\bCHIROPRACTIC\b/, "chiropractic"],
	[/\bPODIATRY\b/, "podiatry"],
	[/\bPHYSICAL[ -]+THERAPY\b/, "therapy"],
	[/\b(?:VETERINARY|ANIMAL[ -]+HOSPITAL|DVM)\b/, "veterinary"],
	[/\bAPRN\b/, "aprn"],
	[
		/\b(?:MEDICAL|CLINIC|PEDIATRIC|DERMATOLOGY|URGENT[ -]+CARE|MD|DO)\b/,
		"medical",
	],
];

type SunbizConnection = Pick<
	SftpConnectConfig,
	"host" | "port" | "username" | "password"
> & {
	hostVerifier: (key: Buffer) => boolean;
};

type SunbizClient = {
	connect(config: SunbizConnection): Promise<unknown>;
	on(event: "ready", listener: () => void): unknown;
	end(): Promise<unknown>;
	exists(path: string): Promise<false | "d" | "-" | "l">;
	createReadStream(path: string): Readable;
};

type SunbizFailure =
	| "sunbiz_credentials_missing"
	| "sunbiz_host_key_mismatch"
	| "sunbiz_login_failed"
	| "sunbiz_sftp_refused";

const failure = (code: SunbizFailure, cause?: unknown) =>
	Object.assign(new Error(code, { cause }), { code });

function readCorpFile(text: string) {
	const items: LeadRadarItem[] = [];
	for (const line of text.split(/\r?\n/)) {
		const read = (field: keyof typeof layout) => {
			const [start, end] = layout[field];
			return line.slice(start, end).trim();
		};
		const name = read("name");
		const zip = read("zip").slice(0, 5);
		const state = read("state");
		const document = read("document");
		const vertical = healthcare.find(([pattern]) =>
			pattern.test(name.toUpperCase()),
		)?.[1];
		if (
			!document ||
			!vertical ||
			read("status") !== "A" ||
			// Daily corporate files often leave Principal State blank while filling Principal ZIP.
			(state && state !== "FL") ||
			!/^\d{5}$/.test(zip) ||
			!FL_PANHANDLE_ZIP3.some((prefix) => zip.startsWith(prefix))
		)
			continue;
		const filed = read("filed");
		const date = `${filed.slice(4)}-${filed.slice(0, 2)}-${filed.slice(2, 4)}`;
		if (!z.iso.date().safeParse(date).success) continue;
		items.push({
			source_key: `sunbiz:${document}`,
			source_row: {
				source: SUNBIZ_SOURCE_ID,
				name,
				kind: "company",
				play_category: "startup",
				vertical,
				address: read("address") || null,
				suite: read("suite") || null,
				city: read("city") || null,
				state: "FL",
				zip,
				filing_type: read("filingType") || null,
				registered_agent: read("agent") || null,
			},
			name,
			qualification: "New Florida healthcare entity",
			estimated_lease_on: null,
			lease_estimate_source: null,
			signals: [
				{
					signal_kind: "entity_formed",
					signal_date: date,
					summary:
						"Healthcare entity filed with the Florida Division of Corporations",
					source_url: `https://search.sunbiz.org/Inquiry/CorporationSearch/ByDocumentNumber?directionType=Initial&inquirytype=DocumentNumber&searchNameOrder=${encodeURIComponent(document)}`,
					payload: { document_number: document },
				},
			],
		});
	}
	return items;
}

function businessDates(now: number, lastOkAt: string | null) {
	const today = Date.parse(centralDate.format(now));
	const first = lastOkAt ? centralDate.format(Date.parse(lastOkAt)) : "";
	const dates: string[] = [];
	for (let day = today - DAY; dates.length < FILE_COUNT; day -= DAY) {
		const date = new Date(day);
		const iso = date.toISOString().slice(0, 10);
		if (iso < first) break;
		if (date.getUTCDay() !== 0) dates.unshift(iso.replaceAll("-", ""));
	}
	return dates;
}

async function readRemoteFile(stream: Readable) {
	const parts: Buffer[] = [];
	let size = 0;
	for await (const chunk of stream) {
		if (!Buffer.isBuffer(chunk)) throw new Error("sunbiz_invalid_chunk");
		size += chunk.byteLength;
		if (size > FILE_LIMIT) throw new Error("sunbiz_file_too_large");
		parts.push(chunk);
	}
	return Buffer.concat(parts, size).toString("latin1");
}

export async function runSunbizDaily({
	env,
	now,
	lastOkAt,
	ingest,
	createClient = () => new SftpClient("sunbiz"),
}: {
	env: Record<string, string | undefined>;
	now: number;
	lastOkAt: string | null;
	ingest: (items: LeadRadarItem[]) => Promise<unknown>;
	createClient?: () => SunbizClient;
}) {
	const dates = businessDates(now, lastOkAt);
	if (!dates.length) return { files: 0, items: 0, runs: [] };
	const config = envSchema.safeParse(env);
	if (!config.success) throw failure("sunbiz_credentials_missing");

	const client = createClient();
	const items = new Map<string, LeadRadarItem>();
	let hostKeyMismatch = false;
	let signedIn = false;
	let files = 0;
	try {
		try {
			client.on("ready", () => {
				signedIn = true;
			});
			await client.connect({
				host: "sftp.floridados.gov",
				port: 22,
				username: config.data.SUNBIZ_SFTP_USER,
				password: config.data.SUNBIZ_SFTP_PASSWORD,
				hostVerifier: (key: Buffer) => {
					const received = createHash("sha256").update(key).digest("base64");
					hostKeyMismatch =
						`SHA256:${received.replace(/=$/, "")}` !==
						config.data.SUNBIZ_SFTP_HOST_KEY.replace(/=$/, "");
					return !hostKeyMismatch;
				},
			});
			if (hostKeyMismatch) throw new Error("host verification failed");
		} catch (error) {
			// The Division's server can accept the login and then refuse the SFTP session.
			throw failure(
				hostKeyMismatch
					? "sunbiz_host_key_mismatch"
					: signedIn
						? "sunbiz_sftp_refused"
						: "sunbiz_login_failed",
				error,
			);
		}
		for (const date of dates) {
			const path = `doc/cor/${date}c.txt`;
			if ((await client.exists(path)) !== "-") continue;
			const text = await readRemoteFile(client.createReadStream(path));
			for (const item of readCorpFile(text)) items.set(item.source_key, item);
			files++;
		}
	} catch (error) {
		try {
			await client.end();
		} catch (closeError) {
			throw new AggregateError(
				[error, closeError],
				error instanceof Error ? error.message : "sunbiz_download_failed",
			);
		}
		throw error;
	}
	await client.end();
	return { files, items: items.size, runs: await ingest([...items.values()]) };
}
