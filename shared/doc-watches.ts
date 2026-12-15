export const watchKinds = ["meeting", "thread", "lease"] as const;
export const decisionWatchKinds = [
	...watchKinds,
	"stalled",
	"deadline",
] as const;
export const watchStates = [
	"ready",
	"outcome",
	"waiting",
	"verify",
	"withdrawn",
	"unavailable",
	"paused",
	"ended",
] as const;
type WatchState = (typeof watchStates)[number];

export type WatchChoice = {
	kind: (typeof watchKinds)[number];
	key: string;
	title: string;
	source: string;
	scope: string[];
	href: string;
};

export type DecisionWatchChoice = Omit<WatchChoice, "kind"> & {
	kind: (typeof decisionWatchKinds)[number];
	basis?: string;
};

export type WatchComparison =
	| {
			kind: "date";
			label: "Notice date" | "Follow-up due";
			previous: string;
			observed: string;
			deltaDays: number;
	  }
	| {
			kind: "amount";
			label: "Allowance gap";
			expectedCents: number;
			observedCents: number;
			areaSqft: number;
			deltaCents: number;
	  };

export type WatchItem = {
	id: string;
	version: number;
	state: WatchState;
	choice: WatchChoice | null;
	summary: string;
	draft: string | null;
	comparison?: WatchComparison | null | undefined;
	note: string | null;
	stale: boolean;
	checked: string | null;
	snoozed: string | null;
	docOnly: boolean;
	history: { at: string; state: WatchState }[];
};

export type NudgeTarget =
	| `thread:${string}`
	| `stalled:${string}`
	| `deadline:${string}:${string}`;

export type DecisionWatchCommand = {
	idempotency_key: string;
	target: NudgeTarget;
	basis: string;
	watch: Pick<WatchItem, "id" | "version"> | null;
	action:
		| "create"
		| "pause"
		| "resume"
		| "snooze"
		| "show"
		| "end"
		| "delivery";
};
