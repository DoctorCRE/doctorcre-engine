function isHighSurrogate(code: number) {
	return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number) {
	return code >= 0xdc00 && code <= 0xdfff;
}

function splitsSurrogatePair(text: string, offset: number) {
	return (
		offset > 0 &&
		offset < text.length &&
		isHighSurrogate(text.charCodeAt(offset - 1)) &&
		isLowSurrogate(text.charCodeAt(offset))
	);
}

export type RangeFailure =
	| "page_mismatch"
	| "range_mismatch"
	| "quote_mismatch";
type Range = { start: number; end: number };
type Evidence<T> =
	| { status: "extracted"; value: T }
	| { status: "abstained"; reason: RangeFailure };

export function verifyEvidenceSpan(
	page: string | undefined,
	{ start, end }: Range,
	quote?: string,
): Evidence<string> {
	if (page === undefined)
		return { status: "abstained", reason: "page_mismatch" };
	if (
		!Number.isInteger(start) ||
		!Number.isInteger(end) ||
		start < 0 ||
		end <= start ||
		end > page.length ||
		splitsSurrogatePair(page, start) ||
		splitsSurrogatePair(page, end)
	)
		return { status: "abstained", reason: "range_mismatch" };
	const value = page.slice(start, end);
	if (!value.isWellFormed() || (quote !== undefined && value !== quote))
		return { status: "abstained", reason: "quote_mismatch" };
	return { status: "extracted", value };
}

export function groundField<T>(
	page: string | undefined,
	range: Range,
	read: (quote: string) => T | undefined,
): Evidence<T> | { status: "needs_review" } {
	const span = verifyEvidenceSpan(page, range);
	if (span.status === "abstained") return span;
	const value = read(span.value);
	return value === undefined
		? { status: "needs_review" }
		: { status: "extracted", value };
}
