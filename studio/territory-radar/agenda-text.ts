import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { RadarHttp, RadarSignal } from "./http.ts";

const numbered = /^\s*(\d+(?:\.\d+)*)(?:[.)]\s+|\s{2,})(\S.*)/;
const development = [
	/\b(?:medical|clinic|hospital|surgery center|surgical|ambulatory|urgent care|dental|dentist|physicians?|health ?care|emergency department|freestanding emergency|certificate of need)\b/i,
	/\b(?:mixed[- ]use|restaurant|drive-(?:thru|through)|coffee|cafe|eatery|brewery|breweries|taprooms?|brewpub|retail|shopping center|store|grocery|outparcels?|pad site|convenience|bowling|entertainment (?:venue|center|complex)|movie theat(?:er|re)s?|cinemas?|pickleball|amusement|hotel|motel|resort|inn|short-term rental)\b/i,
	/\b(?:apartments?|multi-?family|townhomes?|townhouses?|condominiums?|condos?|subdivision|dwelling units|residential units|industrial|warehouse|distribution|manufacturing|flex space|logistics|offices?)\b/i,
	/\b(?:widening|interchange|sewer|water main|stormwater facility|lift station|bridge|land sale)\b|\b\d[\d,.]*\s+acres\b[^.!?]*\b(?:sale|sold|purchase|purchased|bought)\b/i,
	/\b(?:withdrawn|withdraws|denied|denies|under construction|groundbreaking|broke ground|breaks ground|permit issued|permitted|approved|approves|approval granted|public hearing|hearing scheduled|first reading|second reading)\b/i,
	/\b(?:pre-app(?:lication)?|site preview|technical review|concept review|application|notice of receipt|filed|submitted|rezoning request|site plan|letter of intent|sold|sale closed|purchased|acquired|announced|announces|plans|planned|proposed|coming)\b/i,
];
const location =
	/\b\d{1,6}\s+(?:[\p{L}\d.'’-]+\s+){1,8}?(?:road|rd|street|st|avenue|ave|boulevard|blvd|drive|dr|highway|hwy|lane|ln|parkway|pkwy|court|ct|way|circle|cir|place|pl|terrace|ter|trail|trl)\b|\bparcel(?:\s+(?:id|number|no\.?))?\s*[:#]?\s*(\d[\d.-]*\d)\b/iu;

const codeClause = /^\s*(?:§|sec\.?\s*\d+-\d+\b|\d+\.\d+\.\d+|\d{3,}\.\d+)/i;
const listPrefix = /^\s*(?:\d{1,2}(?:\.\d{1,2})?|[a-z])[.)]\s+/i;
const bareHeading =
	/^\s*(?:(?:\d+(?:\.\d+)*|[a-z])[.)]?\s+)?(?:agenda|minutes|packet)(?:\s+packet)?\s*:?\s*$/i;

/** Building-code clauses and procedural headings with nothing under them describe no development. */
export function structuralNoise({
	title,
	summary,
}: {
	title: string;
	summary?: string | undefined;
}) {
	return (
		codeClause.test(title.replace(listPrefix, "")) ||
		bareHeading.test(title) ||
		(/:\s*$/.test(title) && !summary?.trim())
	);
}

export function agendaSignals({
	parent,
	text,
}: {
	parent: RadarSignal;
	text: string;
}): RadarSignal[] {
	const lines = text.split(/\r?\n/);
	return lines.flatMap((line, index) => {
		const entry = numbered.exec(line);
		const headline = entry?.[2];
		if (
			!entry ||
			!headline ||
			!development.some((words) => words.test(headline))
		)
			return [];
		const details = lines.slice(index + 1, index + 3);
		const next = details.findIndex((detail) => numbered.test(detail));
		const summary = details
			.slice(0, next === -1 ? details.length : next)
			.map((detail) => detail.trim())
			.filter((detail) => detail && !codeClause.test(detail))
			.join(" ");
		const title = line.trim();
		if (structuralNoise({ title, summary }) || codeClause.test(headline))
			return [];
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

export async function pdfToText(
	bytes: Uint8Array,
	run: RunPdfToText = runPdfToText,
): Promise<string> {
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

const maxFiles = 150;
const maxBytes = 40_000_000;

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
) {
	const download = "http" in options ? options.http.pdf : options.download;
	const extract = "http" in options ? pdfToText : options.pdfToText;
	let files = 0;
	let bytes = 0;
	let pending = Promise.resolve();

	return (parent: RadarSignal): Promise<RadarSignal[]> => {
		const result = pending.then(async () => {
			if (files >= maxFiles || bytes >= maxBytes) return [];
			files++;
			const pdf = await download(parent.source_url, maxBytes - bytes);
			if (!pdf || pdf.byteLength > maxBytes - bytes) return [];
			bytes += pdf.byteLength;
			return agendaSignals({ parent, text: await extract(pdf) });
		});
		pending = result.then(
			() => undefined,
			() => undefined,
		);
		return result;
	};
}
