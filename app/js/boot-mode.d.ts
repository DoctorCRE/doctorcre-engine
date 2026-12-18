export declare function markPageEntryLoaded(): void;
export declare function resolveDealroomBoot(
  location: Pick<Location, "hostname" | "search">,
): { mode: "live"; options: object } | { mode: "fixture"; options: { selfActor?: string } };
export declare function dealsSaveToEngine(root?: Document): boolean;
export declare const AWAITING_INVOICE_PREFIX: string;
export declare function invoiceHref(key: string): string;
