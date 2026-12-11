export type CsvField = (...aliases: string[]) => string | null;

function readCell(text: string, start: number, separator: string) {
	const isBoundary = (char: string | undefined) =>
		char === undefined || char === separator || char === "\r" || char === "\n";
	if (text[start] !== '"') {
		let next = start;
		while (!isBoundary(text[next])) {
			if (text[next] === '"') throw new Error("invalid_csv");
			next++;
		}
		return { value: text.slice(start, next), next };
	}

	let value = "";
	let from = start + 1;
	for (;;) {
		const quote = text.indexOf('"', from);
		if (quote < 0) throw new Error("invalid_csv");
		value += text.slice(from, quote);
		const next = quote + 1;
		if (text[next] !== '"') {
			if (!isBoundary(text[next])) throw new Error("invalid_csv");
			return { value, next };
		}
		value += '"';
		from = quote + 2;
	}
}

function headerSeparator(text: string) {
	for (const [token] of text.matchAll(/"(?:[^"]|"")*"|[\t\r\n]/g)) {
		if (token === "\t") return "\t";
		if (token === "\r" || token === "\n") break;
	}
	return ",";
}

export function* csvRows(input: string): Generator<string[]> {
	const text = input.replace(/^\uFEFF/, "");
	const separator = headerSeparator(text);
	let at = 0;
	while (at < text.length) {
		const row: string[] = [];
		for (;;) {
			const { value, next } = readCell(text, at, separator);
			row.push(value);
			at = next;
			if (text[at] !== separator) break;
			at++;
		}
		if (text[at] === "\r") at++;
		if (text[at] === "\n") at++;
		yield row;
	}
}

const headerKey = (name: string) =>
	name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, " ")
		.trim();

export function* csvRecords(
	text: string,
	required: readonly (readonly string[])[] = [],
): Generator<CsvField> {
	const rows = csvRows(text);
	const header = rows.next();
	if (header.done) throw new Error("invalid_csv");
	const columns = new Map(header.value.map((name, i) => [headerKey(name), i]));
	if (
		!header.value.some(headerKey) ||
		required.some(
			(aliases) => !aliases.some((alias) => columns.has(headerKey(alias))),
		)
	)
		throw new Error("invalid_csv");

	for (const row of rows) {
		if (row.every((cell) => !cell.trim())) continue;
		if (row.length !== header.value.length) throw new Error("invalid_csv");
		yield (...aliases) => {
			for (const alias of aliases) {
				const value = row[columns.get(headerKey(alias)) ?? -1]?.trim();
				if (value) return value;
			}
			return null;
		};
	}
}
