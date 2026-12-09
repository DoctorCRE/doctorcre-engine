const requiredSections: [heading: string, labels: string[]][] = [
	["What changed and why", []],
	["How you can check it", ["Success", "Failure"]],
	["How to stop or reverse it", []],
];
const boundary = /^#{1,2}\s+(.*?)\s*$/;
const fence = /^\s*(?:```|~~~)/;
const risk =
	/^(?:[-*]\s*)?(?:\*\*)?Risk:(?:\*\*)?\s*(?:low|medium|high)\b(.*)$/i;

type Line = { text: string; code: boolean };

function stripHtmlComments(body: string): string {
	let text = body;
	for (;;) {
		const open = text.indexOf("<!--");
		const close = open < 0 ? -1 : text.indexOf("-->", open + 4);
		if (close < 0) return text;
		text = text.slice(0, open) + text.slice(close + 3);
	}
}

function readLines(body: string): Line[] {
	let code = false;
	return stripHtmlComments(body)
		.split(/\r?\n/)
		.map((raw) => {
			const text = raw.trim();
			if (fence.test(text)) code = !code;
			return { text, code };
		});
}

function readSections(lines: Line[]): Map<string, Line[]> {
	const sections = new Map<string, Line[]>();
	let current: Line[] | undefined;
	for (const line of lines) {
		const heading = line.code ? null : boundary.exec(line.text);
		if (heading) {
			current = [];
			sections.set((heading[1] ?? "").toLowerCase(), current);
		} else if (line.text && (line.code || !risk.test(line.text))) {
			current?.push(line);
		}
	}
	return sections;
}

function hasLabel(lines: Line[], label: string): boolean {
	const pattern = new RegExp(
		`^(?:[-*]\\s+)?(?:\\*\\*)?${label}:(?:\\*\\*)?(.*)$`,
		"i",
	);
	return lines.some(
		(line) => !line.code && Boolean(pattern.exec(line.text)?.[1]),
	);
}

function hasRisk(lines: Line[]): boolean {
	return lines.some((line) => {
		const reason = line.code ? undefined : risk.exec(line.text)?.[1];
		return reason !== undefined && /\w/.test(reason);
	});
}

function sectionErrors(
	heading: string,
	labels: string[],
	section: Line[] | undefined,
): string[] {
	if (!section) return [`Missing "## ${heading}" section.`];
	if (section.length === 0) return [`"## ${heading}" is empty.`];
	return labels
		.filter((label) => !hasLabel(section, label))
		.map((label) => `"## ${heading}" needs a filled-in "${label}:" line.`);
}

export function checkPrBody(body: string): string[] {
	const lines = readLines(body);
	const sections = readSections(lines);
	const errors = requiredSections.flatMap(([heading, labels]) =>
		sectionErrors(heading, labels, sections.get(heading.toLowerCase())),
	);
	if (!hasRisk(lines))
		errors.push('Needs a "Risk: low|medium|high — reason" line.');
	return errors;
}

if (import.meta.main) {
	const errors = checkPrBody(process.env.PR_BODY ?? "");
	if (errors.length > 0) {
		console.error(
			`The pull request description needs a plain-English explanation:\n${errors.map((e) => `- ${e}`).join("\n")}`,
		);
		process.exitCode = 1;
	} else {
		console.log("Pull request description has every required section.");
	}
}
