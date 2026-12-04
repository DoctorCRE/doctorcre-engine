export declare const UI_SOURCE: string;
export declare const SHARED_SOURCE: string;
export declare const UI_SOURCE_EXTRAS: ReadonlySet<string>;
export declare const FORM_ENTRY: string;
export declare const PORTAL_DEAL: string;
export declare const PORTAL_DEAL_ASSET: string;
export declare const UI_ENTRIES: Record<string, string>;
export function isSharedSource(path: string): boolean;
export function isUiAsset(path: string): boolean;
export function uiAssets(
  readSource: (path: string) => Promise<Buffer | string | undefined>,
): Promise<Map<string, Buffer>>;
export function uiBundle(readSource: (path: string) => Promise<string>, entry?: string): Promise<Buffer>;
