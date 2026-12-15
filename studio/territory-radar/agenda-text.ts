import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
	codeClause,
	hasDevelopmentEvidence,
} from "../../engine/territory-radar/noise.ts";
import type { RadarHttp, RadarSignal } from "./http.ts";

const numbered = /^\s*(\d+(?:\.\d+)*)(?:[.)]\s+|\s{2,})(\S.*)/;
const location =
	/\b\d{1,6}\s+(?:[\p{L}\d.'’-]+\s+){1,8}?(?:road|rd|street|st|avenue|ave|boulevard|blvd|drive|dr|highway|hwy|lane|ln|parkway|pkwy|court|ct|way|circle|cir|place|pl|terrace|ter|trail|trl)\b|\bparcel(?:\s+(?:id|number|no\.?))?\s*[:#]?\s*(\d[\d.-]*\d)\b/iu;

function conCases(parent: RadarSignal, text: string): RadarSignal[] {
	const cases = text.split(/(?=\bAL\d{4}-\d+\b)/i);
	return cases.flatMap((block) => {
		const [id] = block.match(/^AL\d{4}-\d+/i) ?? [];
		const county =
			/\b(Baldwin|Mobile|Houston)\s+County\b|\bCounty\s*:\s*(Baldwin|Mobile|Houston)\b/i.exec(
				block,
			);
		const name = county?.[1] ?? county?.[2];
		if (!id || !name || !county) return [];
		const description = block
			.slice(id.length)
			.replace(county[0], "")
			.split(/project\s+description\s*:/i)
			.at(-1);
		const summary = description?.replace(/\s+/g, " ").trim();
		if (!summary || !/[a-z]/i.test(summary)) return [];
		const title = `Certificate of Need application ${id}: ${summary}`.slice(
			0,
			200,
		);
		return [
			{
				external_id: `${parent.external_id}#${id}`,
				source_url: parent.source_url,
				title,
				summary,
				county: name,
				jurisdiction: `${name} County`,
				category: "medical" as const,
				stage: "filed" as const,
			},
		];
	});
}

export function agendaSignals({
	parent,
	text,
}: {
	parent: RadarSignal;
	text: string;
}): RadarSignal[] {
	if (parent.category === "medical") return conCases(parent, text);
	const lines = text.split(/\r?\n/);
	return lines.flatMap((line, index) => {
		const entry = numbered.exec(line);
		const headline = entry?.[2];
		if (!entry || !headline) return [];
		const details = lines.slice(index + 1, index + 3);
		const next = details.findIndex((detail) => numbered.test(detail));
		const summary = details
			.slice(0, next === -1 ? details.length : next)
			.map((detail) => detail.trim())
			.filter((detail) => detail && !codeClause.test(detail))
			.join(" ");
		const title = line.trim();
		if (
			!hasDevelopmentEvidence({ title, summary }) ||
			codeClause.test(headline)
		)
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
			const { agenda, ...packet } = parent;
			for (const file of agenda
				? [packet, { ...packet, ...agenda }]
				: [packet]) {
				if (files >= maxFiles || bytes >= maxBytes) return [];
				files++;
				const pdf = await download(file.source_url, maxBytes - bytes, {
					httpOnly: file.category === "medical",
				});
				if (!pdf || pdf.byteLength > maxBytes - bytes) continue;
				bytes += pdf.byteLength;
				return agendaSignals({ parent: file, text: await extract(pdf) });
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
