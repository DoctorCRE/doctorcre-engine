export declare const PHASES: readonly string[];
export declare const PHASE_BY_SLUG: Readonly<Record<string, string>>;
export declare const ACTOR_LABEL: Readonly<Record<string, string>>;
export declare function phaseLabel(value: string): string;
export declare function knownAuthor(slug: unknown): string | undefined;
export declare function dealTypeLabel(type: string): string | undefined;
