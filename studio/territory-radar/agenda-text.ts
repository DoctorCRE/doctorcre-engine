import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
	codeClause,
	hasDevelopmentEvidence,
} from "../../engine/territory-radar/noise.ts";
import type { RadarIngestItem } from "../../shared/territory-radar.ts";
import type { RadarHttp, RadarSignal } from "./http.ts";

const numbered = /^\s*(\d+(?:\.\d+)*)(?:[.)]\s+|\s{2,})(\S.*)/;
const location =
	/\b\d{1,6}\s+(?:[\p{L}\d.'’-]+\s+){1,8}?(?:road|rd|street|st|avenue|ave|boulevard|blvd|drive|dr|highway|hwy|lane|ln|parkway|pkwy|court|ct|way|circle|cir|place|pl|terrace|ter|trail|trl)\b|\bparcel(?:\s+(?:id|number|no\.?))?\s*[:#]?\s*(\d[\d.-]*\d)\b/iu;

const cleanAgendaLine = (text: string) =>
	text
		.replace(/\s+/g, " ")
		.replace(/^[\s,;:–—-]+/, "")
		.trimEnd();

function conTitle(id: string, applicant: string, summary: string) {
	const action = /^proposes to (.+?)(?:[.!?](?:\s|$)|$)/i.exec(summary)?.[1];
	const facility =
		applicant.match(/\bd\/?b\/?a\s+([^,:]+)/i)?.[1]?.trim() ?? applicant;
	const title =
		facility && action
			? `${facility} asks to ${action.trim()}`
			: facility && !summary.startsWith(facility)
				? `${facility}: ${summary}`
				: summary;
	const suffix = ` (Certificate of Need application ${id})`;
	const limit = 200 - suffix.length;
	if (title.length <= limit) return `${title}${suffix}`;
	const boundary = title.lastIndexOf(" ", limit - 1);
	return boundary > 0
		? `${title.slice(0, boundary)}…${suffix}`
		: suffix.trimStart();
}

const conBoundary =
	/^\s*(?:[A-Z]\.\s*$|(?:[A-Z]\.\s*)?(?:For Informational Purposes Only|Contested Case|Project Modification|Emergency Request):)/im;

function conCases(parent: RadarSignal, text: string): RadarSignal[] {
	const cases = text.split(/(?=\bAL\d{4}-\d+\b)/i);
	return cases.flatMap((block) => {
		const [id] = block.match(/^AL\d{4}-\d+/i) ?? [];
		if (!id) return [];
		const [filing = ""] = block.split(conBoundary, 1);
		const [header = "", description] = filing
			.slice(id.length)
			.split(/project\s+description\s*:/i, 2);
		const county =
			/\bCounty\s*:\s*([a-z]+)/i.exec(header) ??
			/(?:^|[,(;:–—-])\s*([a-z]+)\s+County\b/im.exec(header);
		const name = county?.[1];
		if (!county || !name || !/^(Baldwin|Mobile|Houston)$/i.test(name))
			return [];
		const notice = cleanAgendaLine(header.replace(county[0], ""));
		const proposal = notice.search(/\bproposes to\b/i);
		const applicant = notice
			.slice(0, proposal === -1 ? undefined : proposal)
			.replace(/(?:,\s*(?:AL|Alabama))?[\s,;:–—-]*$/i, "");
		const summary = cleanAgendaLine(
			description ?? notice.slice(Math.max(0, proposal)),
		);
		if (!/[a-z]/i.test(summary)) return [];
		return [
			{
				external_id: `${parent.external_id}#${id}`,
				source_url: parent.source_url,
				title: conTitle(id, applicant, summary),
				summary,
				county: name,
				jurisdiction: `${name} County`,
				category: "medical" as const,
				stage: "filed" as const,
			},
		];
	});
}

type AgendaReference = Partial<
	Pick<RadarIngestItem, "confidence" | "detected_at">
>;

const docket = /^\d+-\d+\s+/;

function agendaRequest(lines: string[], index: number, end: number) {
	const details: string[] = [];
	for (let i = index + 1; i < end; i++) {
		const line = lines[i]?.trim() ?? "";
		if (numbered.test(line) || (details.length && (!line || docket.test(line))))
			break;
		if (line && !codeClause.test(line)) details.push(line);
	}
	return details.join(" ");
}

export function agendaSignals({
	parent,
	text,
	...reference
}: AgendaReference & {
	parent: RadarSignal;
	text: string;
}): RadarSignal[] {
	if (parent.category === "medical") return conCases(parent, text);
	const lines = text.split(/\r?\n/);
	return lines.flatMap((line, index) => {
		const entry = numbered.exec(line);
		const headline = entry?.[2];
		if (!entry || !headline) return [];
		const lead = agendaRequest(lines, index, index + 3);
		if (
			!hasDevelopmentEvidence({
				title: line.trim(),
				summary: lead,
				published_at: parent.published_at,
				...reference,
			}) ||
			codeClause.test(headline)
		)
			return [];
		const resolution =
			docket.test(lead) && /\b(?:resolutions|ordinances)\b/i.test(headline);
		const summary = resolution
			? agendaRequest(lines, index, lines.length)
			: lead;
		const title = resolution
			? summary.replace(docket, "").replace(/\s+\(sponsored by\b.*/i, "")
			: line.trim();
		const match = location.exec(`${title} ${summary}`);
		const locationText = match?.[1] ?? match?.[0];
		const { pdf: _pdf, ...origin } = parent;
		return [
			{
				...origin,
				external_id: `${parent.external_id}#${entry[1]}`,
				title,
				summary,
				...(locationText ? { location_text: locationText } : {}),
			},
		];
	});
}

const runPdfToText = promisify(execFile);

type RunPdfToText = (
	file: string,
	args: string[],
	options: { timeout: number; maxBuffer: number },
) => Promise<{ stdout: string }>;

const pdfHeader = new TextEncoder().encode("%PDF-");

function hasPdfHeader(bytes: Uint8Array): boolean {
	const limit = Math.min(bytes.byteLength, 1024) - pdfHeader.byteLength;
	outer: for (let i = 0; i <= limit; i++) {
		for (let j = 0; j < pdfHeader.byteLength; j++) {
			if (bytes[i + j] !== pdfHeader[j]) continue outer;
		}
		return true;
	}
	return false;
}

export async function pdfToText(
	bytes: Uint8Array,
	run: RunPdfToText = runPdfToText,
): Promise<string> {
	if (run === runPdfToText && !hasPdfHeader(bytes)) return "";
	const directory = await mkdtemp(join(tmpdir(), "territory-radar-"));
	try {
		const file = join(directory, "agenda.pdf");
		await writeFile(file, bytes);
		const extractor =
			process.platform === "darwin"
				? "/opt/homebrew/bin/pdftotext"
				: "pdftotext";
		const { stdout } = await run(
			extractor,
			["-layout", "-f", "1", "-l", "25", file, "-"],
			{ timeout: 60_000, maxBuffer: 16 * 1024 * 1024 },
		);
		return stdout;
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

export function agendaBudget() {
	return { files: 150, bytes: 40_000_000 };
}

export function createAgendaReader(
	options:
		| { http: RadarHttp }
		| {
				download: (
					url: string,
					remaining: number,
				) => Promise<Uint8Array | null>;
				pdfToText: (bytes: Uint8Array) => Promise<string>;
		  },
	run = agendaBudget(),
	sourcesLeft = 1,
) {
	const realHttp = "http" in options;
	const download = realHttp ? options.http.pdf : options.download;
	const extract = realHttp ? pdfToText : options.pdfToText;
	let files = Math.floor(run.files / sourcesLeft);
	let bytes = Math.floor(run.bytes / sourcesLeft);
	let pending = Promise.resolve();

	return (
		parent: RadarSignal,
		reference?: AgendaReference,
	): Promise<RadarSignal[]> => {
		const result = pending.then(async () => {
			const { agenda, ...packet } = parent;
			for (const file of agenda
				? [packet, { ...packet, ...agenda }]
				: [packet]) {
				if (files === 0 || bytes === 0) return [];
				files--;
				run.files--;
				const pdf = await download(file.source_url, bytes, {
					httpOnly: file.category === "medical",
				});
				if (!pdf || pdf.byteLength > bytes || (realHttp && !hasPdfHeader(pdf)))
					continue;
				bytes -= pdf.byteLength;
				run.bytes -= pdf.byteLength;
				let text: string;
				try {
					text = await extract(pdf);
				} catch (error) {
					console.warn(
						"territory-radar: skipping unreadable agenda PDF",
						file.source_url,
						error instanceof Error ? error.message : String(error),
					);
					continue;
				}
				return agendaSignals({ parent: file, text, ...reference });
			}
			return [];
		});
		pending = result.then(
			() => undefined,
			() => undefined,
		);
		return result;
	};
}
