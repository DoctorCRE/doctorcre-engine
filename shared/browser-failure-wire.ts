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

export type BrowserFailureReport = {
	kind: (typeof browserFailureKinds)[number];
	name: (typeof browserErrorNames)[number];
	area?: string;
	route: string;
	status?: number;
};
