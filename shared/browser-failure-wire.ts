export const browserFailureKinds = ["boundary", "app", "runtime"] as const;

export const browserErrorNames = [
	"Error",
	"AbortError",
	"DataCloneError",
	"InvalidCharacterError",
	"InvalidStateError",
	"NetworkError",
	"NotAllowedError",
	"QuotaExceededError",
	"RangeError",
	"ReferenceError",
	"SecurityError",
	"SyntaxError",
	"TimeoutError",
	"TypeError",
	"URIError",
	"ZodError",
] as const;

export const browserFailureSlug = /^[a-z0-9._-]{1,64}$/i;
const browserFailureRoute = /^\/[a-z0-9._-]{0,40}$/i;
// UUIDs (dashed or bare), prefixed IDs such as d-1a2b3c, and long numbers name records.
const recordIdShape =
	/[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}|(?:^|\/)[a-z]-[0-9a-f-]{4,}$|\d{6,}/i;

export const isBrowserFailureArea = (area: string): boolean =>
	browserFailureSlug.test(area) && !recordIdShape.test(area);

export const isBrowserFailureRoute = (route: string): boolean =>
	browserFailureRoute.test(route) && !recordIdShape.test(route);

export type BrowserFailureReport = {
	kind: (typeof browserFailureKinds)[number];
	name: (typeof browserErrorNames)[number];
	area?: string;
	route: string;
	status?: number;
	release?: string;
};
