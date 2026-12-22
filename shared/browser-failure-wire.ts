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
export const browserFailureRoute = /^\/[a-z0-9._-]{0,40}$/i;

export type BrowserFailureReport = {
	kind: (typeof browserFailureKinds)[number];
	name: (typeof browserErrorNames)[number];
	area?: string;
	route: string;
	status?: number;
	release?: string;
};
