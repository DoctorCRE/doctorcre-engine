import type { Browser, LaunchOptions } from "playwright";
export function proveLoadedSearch(options: {
  origin: string;
  syntheticOnly?: boolean;
  timeout?: number;
  engine?: { launch(options: LaunchOptions): Promise<Browser> };
}): Promise<{ code: 0 | 78; receipt: unknown }>;
